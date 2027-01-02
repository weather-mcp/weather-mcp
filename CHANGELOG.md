# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.154.0] - 2027-01-02

### Added

- **A measured reading for places in Trentino (Italy), with no key.** The default answer of `get_current_conditions` now ends with the latest temperature and humidity of one nearby station of Meteotrentino, the weather service of the Autonomous Province of Trento, with its distance, elevation and age. A place just outside the province, south of 46° N, can get it too. The values are raw and CC BY 4.0; wind and precipitation are left out, because the service does not say how it sums or averages them.
- **`get_current_conditions` ends with a measured report in Niue and Tokelau.** Below the model values stands the latest report of Niue's airport, or of Nukunonu in Tokelau: temperature, dew point and wind, with its time. New Zealand's MetService publishes both every hour through the WMO Information System, as for 48 countries before. Tokelau has this one station, so Atafu and Fakaofo get no report.
- **`get_current_conditions` shows the report of a near airport below model values.** Outside the US the answer was a model value, and a measurement came only on request. Where no station of a national weather service is shown, it now ends with the latest report of the nearest airport within 25 km: temperature, dew point, wind and weather, with the distance and the age. For Suva the airport said 26°C at 16.5 km. The main report does not change, and neither do US answers, answers that already show a national station, and `source: "metar"`. A missing section says nothing about the weather. Not in `get_weather_summary`.
- **`get_marine_conditions` shows the measured sea level at a French tide gauge.** For mainland France, Corsica, Monaco, New Caledonia, French Polynesia, Wallis and Futuna, Saint-Martin, Saint-Pierre and Miquelon, and the overseas departments, a gauge within 25 km gives its newest height above the chart zero, the change in the hour before, the time and the operator. The data is from Shom and its REFMAR partners. It is raw and unchecked: not a water depth, no tide prediction and no flood warning. A gauge whose zero Shom does not know is not shown, nor is one that is silent, stands still or jumps. No key is needed.

### Changed

- **Places in Trentino no longer get a station of South Tyrol.** Trento had the reading of Salorno, 19 km away, and now has one from its own city. South Tyrol and its neighbours in Belluno and Lombardy are as before.
- **The answer for a place with no source of warnings is shorter.** In Mauritius, Chile or French Polynesia, `get_alerts` and `get_weather_summary` listed every covered country in about ten lines. One line now links to [that list](./docs/COVERAGE.md#countries-with-official-warnings), which also names each European country. That it is not an all-clear, the map of the World Meteorological Organization and the official service of an overseas place stay. When the country lookup failed, the answer now says to ask again because the point may be in a covered country.
- **`get_historical_weather` puts the official daily record first for recent US dates.** The table with the high, low and precipitation of each day stood below up to 500 station reports. It now stands above them. Only the order changed. Answers from the archive are as before.
- **`get_marine_conditions` names the source of its waves, swell and currents everywhere.** Where the values come from Open-Meteo, which is everywhere but some US waters, no line said so. The answer now has `*Data source: Open-Meteo Marine — model values, not observations*`. No value changed. An answer without any value of the model, as for a city inland, has neither this line nor the wave glossary and the colour key.

### Fixed

- **The hourly forecast no longer says that rain falls as snow.** Outside the US, the line on snow and freezing level for each day could end with `any precipitation falls as snow down to the ground`. Munich had those words on 1 January, with rain at 5 to 7 °C in the rows above. The value behind them does not mean what they said, so they are gone, and the server no longer asks for it. The snow on the ground and the freezing level stay. They came with v1.99.0.
- **A long forecast no longer ends with a day that only looks dry.** With 16 days, the last day could show nothing but a UV index (London) or a chance of precipitation (Singapore, 69%), because the model had ended. Such a day, or hour, is now left out, and a line says so. `get_weather_summary` uses the same list.
- **`get_alerts` lists the same European warning once.** When a weather service replaces a warning but does not name each old message, both stay in force, and the answer printed them word for word with only another time of issue. At Innsbruck one storm warning stood there two and three times. Now the newest stands there alone, and the counts have it once. Warnings that differ in anything else, such as the area, the times, the colour or a word of the text, stay apart. This also holds for the list and the counts in `get_weather_summary`.
- **`get_lightning_activity` no longer says SAFE when it has only just begun to watch.** The first question about a place read `🟢 SAFE (LIMITED DATA)` after some seconds without a strike nearby. Until it has watched the place for 15 minutes without a break it now reads `⚪ UNKNOWN (JUST STARTED WATCHING)`, also when a strike over 50 km away is listed. The 15 minutes start again when the connection to the feed was lost, and after the computer slept or its clock was changed by over a minute. The answer says how long it has watched and, after such a break, why, and tells you to look at the sky. `UNKNOWN (NO RECENT DATA)` no longer turns into SAFE through a lost connection: after the 15 minutes it stands again until a strike comes in from any place the server watches. A strike within 50 km keeps its level from the first second, and after 15 minutes the headings are as before. This also holds for `get_weather_summary`.
- **A wrong clock or a sleeping computer no longer adds watched time in `get_lightning_activity`.** When the computer's clock was behind for a moment while the connection returned, some seconds of watching could read as a whole hour, with a plain SAFE. A sleep could count as watched too. Watched time now follows a clock that nobody can set. A clock that is set back no longer turns `UNKNOWN (NO RECENT DATA)` into SAFE, and the strikes are always those of the printed time window. This also holds for `get_weather_summary`.
- **`get_alerts` names the places of the gravest European warnings that it does not show.** At Innsbruck the answer listed ten orange warnings of other Austrian districts, and the city's own was only counted. Where warnings are matched to the whole country, a line now gives the areas of the gravest ones left out, at most 40 names and 1,000 characters, and says how to see them. The order and the counts are unchanged.
- **The short form of the warnings says where and when the gravest European ones are.** At Bordeaux `get_weather_summary` said `Red: 2` and that warnings may not affect you; both were for Gironde, the city's own department. With `detail: "summary"`, `get_alerts` and `get_weather_summary` now name the areas of the red warnings of the country, or of the orange ones when none is red, at most 40 names and 1,000 characters, with the first and last start and end. In the countries matched by drawn area, such as Switzerland, the line speaks only of the warnings listed for your point, and says how many of them are not drawn over it. The counts are unchanged.
- **The short form shows New Zealand's own colour.** MetService's `Heavy Rain Warning - Orange` read `Moderate: 1`. The colours are now counted below the severities when one is orange or red, and up to three of the orange and red warnings over your point have a line with headline, start and end, above the lines by severity.
- **A red European warning never has an orange circle, and an orange one never a yellow one.** Germany publishes its red warnings as `Severe`, so `get_alerts` showed `🟠 … Red (Severe)`. The circle now takes the colour when it is the stronger one. The severity is shown as published, and the order is unchanged.
- **`get_alerts` counts the warnings elsewhere also when it lists one of unknown area.** In countries whose warnings are matched by their drawn area, one with an unusable drawing took that count away. Jakarta got one warning for the Riau Islands, and nothing said that 20 more were in force in Indonesia. Now a line does, and says that this is not an all-clear. `get_weather_summary` has it too.
- **New Zealand's orange warnings have an orange circle in `get_alerts`, and its red ones a red circle.** MetService publishes them as `Moderate` and `Severe`, so a yellow circle stood above `Heavy Rain Warning - Orange`. The circle now takes MetService's own colour when it is the stronger one. The severity is shown as published, and the order is unchanged.
- **A list of area names can no longer print a mark that its source did not write.** A name that ended in an unfinished character code, such as `&#9989`, was completed by the semicolon between two names, and a ✅ could show in the area line of a warning. No source is known to have sent one. The lists in `get_alerts`, `get_weather_summary`, `get_river_conditions` and `get_aviation_weather` and the line on places with the same name now part such a code.
- **`get_aviation_weather` no longer leaves snow, wind shear or storm clouds out of the decoded forecast.** `-SNRA BR` read `weather -RA BR`, because the source sends a mixed group in parts. Each line now reads its weather from its own group of the raw text. Low-level wind shear and towering cumulus or cumulonimbus, which stood only in the raw text, have words of their own: `low-level wind shear at 2,000 ft (wind 120° at 20 kt)`, `no ceiling; towering cumulus (SCT, 2,000 ft)`. A cloud layer that cannot be read no longer gives `no ceiling`. For `CAVOK` the line has the source's `NSW`, no significant weather. When weather of a forecast cannot be read with certainty, a line says that the decoded lines may leave out a part of it (weather, wind or cloud).
- **`get_agricultural_weather` projects to the last day that it has.** Just after midnight the seventh day has no value yet, but the line still read `Projected through Jan 7`. It now names the last day in the sum, and counts any day before it that has no value.
- **A saved place whose name no call matches says so.** Names are compared in small letters, so `Beach`, typed into the file by hand, was listed like any other, and asking for it gave `not found. Available locations: … Beach`. The list now has a line that says so, and the error names it apart from the available ones. For a damaged entry under such a name the list now says `No tool call can use this entry`, because the name itself can still find another place. Nothing in the file changes.
- **`get_river_conditions` gives no percentage for a stage below zero.** St. Louis read `-24% of action stage` at -2.65 ft. The zero of a gauge is a chosen height, not the river bed, so such a share means nothing. The stage, the flood category and the flood levels stay.
- **`get_weather_imagery` gives no satellite link where no satellite can see the place.** For Cape Town, Berlin or Nairobi it linked a picture of the Americas that can only be blank there. It now says that no satellite of this tool sees the place, and that this says nothing about the weather. Places at the edge, such as London, keep their link.
- **`get_lightning_activity` no longer says that saved places are watched from the start when that is turned off** with `WEATHER_LIGHTNING_PREWARM=false`.
- **`get_marine_conditions` has no empty `Wave Conditions` heading** where the wave model has no values, as on Lake Geneva, and says that smaller lakes are not in the model.
- **`get_current_conditions` says when the US station stands much higher or lower than your point.** At Donner Pass the station is 17.7 miles away and some 1,800 ft lower. Its line now ends with `much lower than your point (about 7064ft)`, from a difference of more than 200 m. The height comes with the forecast, so the words are there after a forecast for the place or with `include_fire_weather`, and no new request is made. No value is corrected.
- **The fire weather section has no empty `Atmospheric Monitoring:` bullet.** Mixing height and transport wind stand there as before.
- **`get_river_conditions` says when NOAA's river forecast has more times** than the one shown: `NOAA's forecast for more times: use detail="full".`
- **`get_current_conditions` shows a gust that a US station reports without a wind speed.** There was no wind line at all. It now reads, for example, `gusting to 56 mph from 230° (wind speed not reported)`.
- **The river forecast of the flood model names its first day.** It said `starting today` also when the model gave no value for today. It now reads, for example, `starting Jan 3, the first day that has a value`.
- **US current conditions say when the report has no temperature or no wind.** At Crater Lake the answer was a wind of 0 mph and nothing else; at Key West the wind line was simply missing. A line now says that NWS gives no readable value for this report. Without a temperature it also names `source: "openmeteo"`, which gives a model value for your place.
- **`get_marine_conditions` no longer lists noise as tides.** Off Stavanger it gave 21 highs and lows in 48 hours, some an hour apart. When the model gives more than any tide can have (17), one line now says that it shows no clear tide here. Other tide lists are as before.
- **Water temperatures in `get_marine_conditions` start with your unit.** With metric units it read `60.1°F (15.6°C)`; it now reads `15.6°C (60.1°F)`. This is for the modelled sea temperature, the buoy and the tide station. Both units are still given.
- **`get_historical_weather` shows the last days of 2026 in Switzerland again.** MeteoSwiss adds a year to its history files only in February. Until then the server did not look for days of the year before, although the file of recent values still held them, so Bern had no Swiss section for 29 to 31 December. It now looks there too. When that file has started again with the new year, the days are missing as before: they read `no value`, or there is no section.
- **`get_wildfire_info` gives no all-clear for American Samoa and the Northern Marianas from a source that does not cover them.** The US fire agencies publish no fires there, but both places could read `✅ No active wildfires found`, because the country lookup says "United States". They now get the satellite detections. With `source: "nifc"` the answer says that the place is outside the coverage, also beside fires on Guam. Guam, Puerto Rico, the US Virgin Islands and Hawaii are as before.
- **`get_wildfire_info` gives no all-clear across the US border.** The US fire agencies list no fires in Canada or Mexico, but San Diego could read `✅ No active wildfires found within 100 km`, although that circle reaches into Mexico. When the circle reaches or nearly reaches land that the list does not cover, the answer now says so, names the country and points to `source: "firms"`, which looks at the whole circle. The line also stands beside fires that are found. At the usual 100 km this applies to San Diego, El Paso, Tucson, Detroit, Cleveland, Buffalo and Miami, for example, and to Guam. A circle wholly inside the US is as before. A point for which the country lookup names no country, such as the open sea, gets no all-clear either.
- **`get_wildfire_info` names the satellite detections that are just over its time limit.** A satellite passes at about the same time each day and its data come about 3 hours later, so yesterday's fires could vanish from the answer before today's pass was in the data. A line now gives their number and the age of the newest, and says that a fire there can still be burning. They do not count and set no level. With a key and `day_range: 5`, a note says that the data can cover up to a day less.
- **`get_wildfire_info` shows both sizes of a US fire when they disagree.** A fire read `2346 acres`, the mapped part, while 13,648 were reported. When the two differ by more than a tenth, both are shown, also when only the separate list of incidents has the larger one. A fire with only a reported size no longer reads `not reported`. A fire under one acre no longer reads `0 acres`, a discovery time ahead of the clock gives no `Days Active: -1`, and a detection with no fire power reads `not reported` and not `0.0 MW`.
- **`get_air_quality` says that the US AQI lags.** Its particle part is a mean of 24 hours, and the PM2.5 below it is for one hour, so on the day that smoke arrives the category can read `Moderate` beside a high PM2.5. A line under the US AQI now says so, also where it stands on the second line beside the European index.
- **`get_air_quality` marks the peak of a day that has hours missing.** The last day often has only a few hours, and its peak read like that of a whole day. It is now `or higher (data incomplete)`, or a line says that the data end before the day does. When there is no index at all, the answer says so, and that this says nothing about the air.
- **A missing hour no longer hides known smoke in `get_air_quality`.** With one hour missing, a day with a forecast of 180 μg/m³ read `not known`, or the smoke section was left out. It now reads, for example, `highest known about 180 μg/m³, around 3 PM (hours missing)`.
- **A Canadian health index below 1 is no longer shown as a low risk in `get_air_quality`.** The scale begins at 1, so such a value is an error of the source and is now `not available`. None has been seen.
- **`get_alerts` shows when Japan has an Urgent Warning in force.** Since May 2026 JMA has the level `危険警報` (Level 4) between a warning and an emergency warning. The bulletin names it only in its texts, and its list keeps the old name, so a storm surge at Nemuro on 25 December read as an ordinary warning. The texts now stand verbatim above the list, with one line in English that names the hazard where it is a known one, and no ✅ stands beside them.
- **Japanese warnings keep their notes.** A thunderstorm advisory now has `**Notes:** 竜巻 (tornado), ひょう (hail)`, and a heavy rain advisory its landslide note. They were left out.
- **A drill, a test or a cancelled bulletin of Japan is no longer read as a real one.** One line names it, the bulletin before it answers, and there is no ✅. A bulletin whose status, type, headline or notice is damaged or repeated gives no ✅ either.
- **`get_alerts` in Canada counts the alerts for your point apart from those nearby.** Moose Jaw read `8 active alerts found`, and seven were for districts around it. It now reads `1 active alert for this point, and 7 for areas within about 25 km`, with the point's own first. Every alert that the list had is still in it, and one whose area holds your point is always printed.
- **A Canadian alert stays until its event is over.** It went at the end of its message, which can be hours earlier, and a ✅ could come in the middle of a snowfall when the renewal was late. An end that cannot be read, or has no time zone, keeps the alert.
- **An old marine page of Environment Canada no longer says that no warning is in effect.** Lake Simcoe had that sentence from a page of 1 December. From a page over 24 hours old the answer now says only how old it is. Where the page says that its forecasts have ended or are unavailable, as in much of the Arctic, the answer prints that text at any age of the page, and says that the empty list does not show whether a warning applies now.
- **Cancelled US alerts are no longer counted as active** in `get_alerts`. The headline reads, for example, `1 active alert found, and 1 cancelled`. The banner for a life-threatening alert leaves out one whose ends are both past.
- **`get_marine_conditions` says when a high or low water may be missing**, because the tide list had hours without a value. Lake St. Clair has its own name and is no longer called Lake Erie.
- **`get_weather_imagery` no longer calls an old satellite picture current.** From 3 hours on it has another heading and a warning, and its age is in hours or days. The attached map is judged by its own scan time. A radar forecast frame has `(forecast)` in its heading.

## [1.153.1] - 2027-01-01

### Fixed

- **`get_alerts` no longer hides a message that a weather service marked as a test.** Some services have sent real warnings marked this way, and this server left them out without a word, under an all-clear. In the countries read from a national CAP feed, a line now says how many such messages would be in force, with their headlines, and the answer gives no all-clear. They are still not listed or counted as warnings. This also holds for `get_weather_summary`.
- **`get_alerts` no longer gives an all-clear for eight more countries where a warning can be missing from the feed that this server reads.** An answer there says why and, where one is known, gives the service's own page. Warnings in the feed are listed as before, under a line that the list is not complete. This also holds for `get_weather_summary`.
  - **Panama:** the weather service sent a three-day warning of rain and storms (17 to 20 September 2026) marked as a test, and this server left it out.
  - **Turks and Caicos Islands:** the small craft advisory of 19 October 2026 was to hold until 21 October by its text, and ended in the feed on 19 October.
  - **Belize:** the weather service often renews a warning only after the earlier one has ended, 5 minutes to 2.5 hours later.
  - **Bahrain:** the weather service has sent messages with the text of a usual warning marked as tests, eight of them in the second half of 2026 with no other warning beside them.
  - **Qatar:** press headlines of March, May and July 2026 name warnings of strong wind and high seas that were not in the feed.
  - **Tanzania:** press reports name advisories of heavy rain for 25 to 30 December 2026 that were not in the feed.
  - **Libya:** a message about strong wind and high waves (29 November 2026) stood in the feed only marked as a test.
  - **Thailand:** only heavy rain warnings have been seen in the list, so a warning of strong wind, high waves or storms can be missing.

## [1.153.0] - 2027-01-01

### Fixed

- **`get_alerts` shows the right issue time for new Brazilian warnings.** INMET writes the time of issue in UTC but labels it as Brasília time, so `**Issued:**` was three hours late and could lie in the future. It is now corrected when the read itself proves the fault, which is in about the first two and a half hours after the issue, and the answer says so. Later it is shown as published. The start and end times were always right.
- **The reason why the Dominican Republic never gets an all-clear is right again.** It said that INDOMET's list holds its 50 newest messages. The list holds recent messages only, 50 at most, and had 7 on 31 December.
- **`get_current_conditions` with `source: "metar"` finds airports that report only every few hours.** The usual search gives reports of about the last hour, so such an airport was never found. When that search finds no station, the server now asks once for the last 6 hours and shows the newest report with its age. For a far station the warning now reads `Nearest station with a recent report is 91 mi away`, because a nearer one that reports less often can exist.
- **`get_alerts` no longer lets a US warning look finished before it starts.** NWS gives each message an end of its own, often before the hazard begins. When the hazard ends later, the line now reads `Expires: … (the end of this message, not of the hazard: see Ends)`. All times stay. This also holds for `get_weather_summary`.
- **`get_historical_weather` says when a storm report day is not over.** `No storm reports within 25 miles.` stood under a day that ran for 14 more hours. It now reads `No storm reports within 25 miles so far; this report day ends at 12:00 UTC on 2027-01-01.` A running day that has reports says so too.
- **`get_current_conditions` with `source: "metar"` no longer says that there is no station when an airport is only silent.** The heading now says that there is no recent report nearby.
- **`get_space_weather` says why two storm levels can differ.** `G1 (Minor)` from the Kp could stand above `below G1 (none)` from NOAA's scale without a word. The first is for a 3-hour period, the second for the time beside it.
- **`get_marine_conditions` reads `Next 1 day`**, not `Next 1 days`.
- **Rain far below freezing is explained.** On a high mountain the model can give rain at a temperature where none falls: the summit of Kilimanjaro read `High -3°C / Low -8°C`, 21 mm and `Slight rain`. When the model gives rain at -2 °C (28 °F) or colder, a line now says to expect snow or ice. The temperature as it is printed decides. The line is in the daily and hourly forecast, in current conditions from Open-Meteo and in the summary. The limit is this project's own, and the amounts are unchanged.
- **`get_forecast` with `include_astronomy` has sunrise, sunset and daylight for US places.** The forecast of the National Weather Service has none, so only the moon and the twilight were there. They are computed by this server, with one line for a polar day or night. Without `include_astronomy` the US answer is unchanged.
- **The hourly forecast is complete in zones with a part hour.** In Newfoundland and the Marquesas the last hour of the last day was missing. In India, Nepal and other such zones the list started up to an hour late: at 4:06 in Kathmandu with 4:45. It now starts with 3:45, the hour that is running, and ends with the last hour of the day. With 16 days the source has no such last hour in Newfoundland and the Marquesas, and a line says so.
- **The forecast of `get_air_quality` is complete in zones with a part hour**, in the same way: it starts with the hour that is running and holds the last hour of the last day. With 7 days, all that the model has, the last line counts the missing hour.
- **The hours of a forecast no longer depend on the dates that came with it.** In `get_forecast` (hourly) and `get_air_quality`, a damaged date in the answer could end the list too early. When midnight passed while an answer from Open-Meteo was on its way, the list showed the day that had just ended; now it starts with the new day, also for its heat and frostbite lines, and a line says when fewer days are left. On the Chatham Islands the running hour was missing just before the clock goes back.
- **The heat and frostbite line and the hourly list agree in zones with a part hour.** In India or Newfoundland the line could say that its hour had passed while that hour was still running.
- **The daily `get_forecast` says late in the day that today is partly over.** From 18:00 at the place, a line under today's heading says that the values from Open-Meteo are for the whole day, and that `granularity: "hourly"` shows what is ahead. Forecasts from NOAA and MET Norway count only what is ahead and have no such line.
- **`compare_models` says when the models differ on rain or snow.** Such a day could read `Agreement: Good`. It now says `some models give rain and others snow`, and its word is no better than `Moderate`.
- **Rain far below freezing is explained in more places**: in past weather from the archive, by day and by hour, and in `compare_models` and `ensemble_spread` when every high of the day is that low.
- **Hourly lists no longer end at 10 PM after the clocks go back.** When the clock went back inside the range, the last hour of the last day was missing in `get_forecast` and `get_air_quality`. It is now there, with no more requests. With all the days that the source has, 16 or 7, a line says that the hour is missing.
- **`get_alerts` finds warnings beside your point across longitude 180°.** In the countries whose warnings are matched by drawn area, one drawn within 5 km of your point is listed and takes the ✅ away. Near 180° it was missed when its area crossed that line or lay on its other side, so a ✅ could stand there. Of these countries only New Zealand is near it. Away from that line nothing changes.
- **A damaged rain amount no longer breaks `get_historical_weather`.** When the archive sends something that is not a number, that one value is left out and the other rows stay.

- **A damaged time from Google no longer costs the whole answer of `get_alerts`.** At `detail: "standard"` and `"full"` one time that was not text turned every warning into an error. It now reads `not clear`, and the warning stays listed. A date that does not exist, such as 30 February, is shown as published and no longer as 2 March.
- **`get_alerts` no longer gives an all-clear for the Solomon Islands.** On 1 January it said that there were no active warnings nationwide while heavy rain warning number nine was in force for all provinces. The Solomon Islands Meteorological Service had not put that warning into the feed that this server reads, nor three earlier ones. No answer has a ✅ there now: it says that a warning can be missing and gives the service's own site, https://met.gov.sb/. Warnings that are in the feed are listed as before, under a line that the list is not complete. This also holds for `get_weather_summary`.
- **`get_alerts` no longer gives an all-clear for more countries where a warning can be missing from the feed that this server reads.** An answer there says why and gives the service's own page. Warnings in the feed are listed as before, under a line that the list is not complete. This also holds for `get_weather_summary`.
  - **Costa Rica:** after IMN's warning of strong wind of 30 December, the feed had nothing about it for about 23 hours, and on eight earlier days of December IMN's warning was not in the feed that day.
  - **Madagascar:** the weather service has a separate alert system for cyclones, and the feed held no message when cyclone Gezani struck in February 2026.
  - **Botswana:** the weather service has left warnings out of the feed before (floods of February 2025).

### Changed

- **`get_weather_summary` shows the rain amounts of the US forecast.** `Precipitation Chance: 100%` stood there without the 1.81 in that `get_forecast` gave for the same night. The line is the same as there and costs no further request. When NWS sends no amounts, there is no line; that does not mean that it stays dry.
- **`get_current_conditions` with `source: "metar"` says when no cloud is reported.** About four in ten airport reports had no `Sky` line, because the sky was clear. It now reads, for example, `No cloud reported below 12000ft (automatic station)`. Each code in the report is taken at its word: `CAVOK` speaks only of the sky below 5,000 ft. A report that says nothing about clouds still gets no line.
- **US current conditions name the station.** The line read `https://api.weather.gov/stations/KCCU`. It now reads like `Copper Mountain - Red Cliff Pass (KCCU), 5.2 mi away, elevation 12028ft`, with the units that you set. What NWS does not give is left out.
- **`get_weather_summary` says when the gravest warnings start and end.** For a red warning at Basel it showed only `Red: 1` and `Very strong gale`. Now a line follows, such as `- Red: Very strong gale — **Onset:** … | **Expires:** …`. This is for warnings at your point that are red, or `Extreme` or `Severe` where the source has no colours: three at most for each source, then the count of the others. The times and their labels are those of `get_alerts`, which has the lines at `detail: "summary"` too. Where warnings are known only for the whole country, there is no such line. Every count and every all-clear is unchanged.
- **The count of warnings says how many begin later.** `⚠️ **2 active alerts found**` could stand over a storm that starts in two days. It now reads `⚠️ **2 active alerts found** (1 of them begins later)`. This is for the US, the European countries of MeteoAlarm and MET Norway's own list, whose start times are certain. The count, the order and every all-clear are unchanged.
- **Snowfall in metric units is in cm everywhere**, as in the forecast. `get_historical_weather` gave `12.0 mm`, which reads like water; it now gives `1.2 cm`. So do current conditions from Open-Meteo. Inches are unchanged.
- **A US station that reports neither weather nor precipitation says so.** Road and citizen stations send nothing about rain or snow, and the silence read as dry. A line now says `**Rain or snow:** not in the report of this station. This does not mean that it is dry.`
- **The time of a Japanese warning bulletin is easier to read.** Beside the published `2027-01-01T04:59:00+09:00` stands `(Jan 1, 2027, 4:59 AM GMT+9)`, in the 12-hour or 24-hour form of your setting.
- **Radar times are on the clock of the place.** `get_weather_imagery` printed `2026-12-31T22:20:00.000Z`; it now prints `Dec 31, 2026, 5:20 PM EST`, or the 24-hour form if the server is set to it. Satellite scan times stay in UTC, as published.

## [1.152.4] - 2026-12-31

### Fixed

- **`get_river_conditions` in Canada no longer fails when one station cannot be read.** One failed reading made the whole answer an error, so the good stations nearby were lost. They are now shown, and the station that could not be read keeps its place in the list and says so, with a line above that this is not an all-clear. When no station has a reading and one could not be read, the answer is still an error.
- **`get_river_conditions` marks a very small forecast flow that is at its flood level.** In NOAA's forecast series a flow under 0.5 cfs was compared as 0, so `0.4 cfs` at an action level of 0.4 cfs had no mark. It is now compared by the number that is printed.
- **`get_historical_weather` names the hours without reports.** For recent US dates, a hole at the start or in the middle of the reports looked like quiet hours. A line below the rows now names it: `**Hours without reports:** Dec 20, 2026, 9:53 AM to Dec 20, 2026, 3:53 PM. *The weather of these hours is not known.*` One or two missed hourly reports are usual and get no line.
- **`get_aviation_weather` shows the station's own METAR when it has no TAF.** For such a `station` the answer had only the METAR of the nearest airport with a TAF. It now has both, each under its own name, and the TAF still says which airport it is for.
- **`get_wildfire_info` says when it could not check how old the satellite data are.** Outside the US it used such data without a word. Which data are used did not change.

### Changed

- **`get_river_conditions` gives the flood model near the US where NOAA has no gauge.** With `source: "auto"`, a place in northern Mexico or the northern Bahamas with no NOAA gauge in range got no river data, only the advice to ask again with `source: "openmeteo"`. It now gets the modelled discharge at once, with a line that NOAA has no gauge there and that this is not an all-clear. A NOAA gauge in range is still shown. When the country cannot be found, the answer is as before.
- **The tool reference is short enough to read.** `docs/TOOLS.md` went from 600 KB to about 130 KB. For each tool it now has the parameters with limits and defaults, an example, what each part of the answer means, where it covers, and what the answer does not say. The sections for single countries are tables. How the server waits, chooses, counts and refuses is in `docs/TOOL_CONTRACTS.md`, `docs/ERROR_HANDLING.md` and `docs/COVERAGE.md`. All headings that other pages link to are kept. No output changed.

## [1.152.3] - 2026-12-31

### Fixed

- **`get_alerts` reads all warnings of a storm day in Europe.** When a country's full MeteoAlarm feed is too slow, the server reads the short list and the document of each warning, and it stopped at 200. On 31 December the Swiss list named 267, so 67 were left out and only counted as `could not be read`. The limit is now 1,000. The most severe warnings are read first. Those of unknown severity are no longer read last. This also holds for the Netherlands.
- **`get_space_weather` no longer shows a storm watch for a day that is a year ahead.** NOAA's watch messages list their days with no year. A message issued just after midnight UTC on 1 January that still listed 31 December was read as 31 December of the new year, so the finished day stayed in the answer as a watch in effect. The same happened with the last day of any month in a message issued on the first of the next. Such a day now counts as past.
- **`get_forecast` no longer leaves out the frostbite line for the last night.** On the US daily forecast a line for the hours after midnight stood under the next day. When that day was not in the list, for example with `days: 1`, the line was missing. It now stands under the night, for the hours that belong to it.
- **US current conditions name no fog when the report gives another cause.** The word beside the visibility came from the number alone, so light snow at 0.8 miles read `(fog)` and heavy rain at 2 miles read `(haze/mist)`. When the report names snow, rain, smoke, dust or another cause, and no fog, mist or haze that fits, the line now has the number only.
- **A hidden sky is in words.** `**Cloud Cover:** VV at 1411ft` now reads `Sky hidden, vertical visibility 1411ft`.
- **`compare_models` names every model that expects other weather.** It named two at most, so a third one with a thunderstorm was left out. This is the conditions line of `detail: "standard"` and `"full"`; `"summary"` stays one short line for each day.
- **`compare_models` and `ensemble_spread` count a day without a comparison.** With such a day in the range, also at its end, `Good across all 2 days` now reads `Good on the 2 of 3 days that could be compared`.
- **`get_aviation_weather` no longer puts an upper limit on a hazard that goes higher.** For a SIGMET with `TOP ABV FL490` the altitude read `up to 49,000 ft (FL490)`. It now reads `tops above 49,000 ft (FL490)`. The raw SIGMET below it was always right.
- **`get_aviation_weather` names the second turbulence or icing value of a pilot report.** A report of `CONS LGT CHOP OCNL MOD CHOP` read `turbulence LGT CHOP`. It now reads `turbulence LGT CHOP and MOD CHOP`.
- **`get_aviation_weather` no longer says `no ceiling` for a broken, overcast or obscured layer that has no height.** The line now says `ceiling height not stated`. Beside a layer with a height it says `ceiling 3,000 ft (OVC), or lower: another layer has no height stated`.
- **`get_river_conditions`: a US gauge just under its action level no longer reads `100% of action stage`** beside `NO FLOODING`. It now reads, for example, `99.6%`. A gauge that prints at its action level reads `100%` or more, also when it is a little under it before rounding, and a flow of `under 0.1 cfs` no longer reads `0%`.
- **`get_space_weather` says when NOAA's aurora file is old.** When the time it is valid for is more than 3 hours ago, a line beside the chance says that it may not hold now. The number stays.
- **`get_aviation_weather` shows the age of a METAR from 2 hours on**, as in `## Latest METAR — EGPI (5.7 hours ago)`. An airfield that is closed sends no new ones.
- **`get_historical_weather` says what the recent US reports leave out.** The rows from NOAA never had precipitation amounts or wind gusts, and nothing said so. One line above them now does, and says that it does not mean there were none.
- **More times in `get_alerts` follow the 12-hour or 24-hour clock.** Some times that this server formats itself were always on the 24-hour clock: those of Google's alerts, the update time of Environment Canada's marine zones, and the times of the avalanche bulletins of Switzerland, Austria and Italy. With the 12-hour setting, which is the default, `valid until 2026-12-28 17:00 Swiss time` now reads `valid until 2026-12-28 5:00 PM Swiss time`. In `get_weather_summary` they also follow `time_format` and `units` of the call. The 24-hour text is unchanged, and so is every time that is shown as its source published it.
- **The modelled sea section of `get_marine_conditions` has a heading that fits.** `## 🌊 Modelled Tide and Sea Temperature` also stood above a temperature alone, for example beside official US tide predictions. It now reads `## 🌊 Modelled Sea Temperature` there, and `## 🌊 Modelled Tide` where only the tide follows.
- **Model values are no longer called an observation.** `get_air_quality` and the Open-Meteo report of `get_marine_conditions` put `Observation Time` above values that a model computed. The label is now `Modelled Values For`. The air quality answer, also in `get_weather_summary`, now says where these values come from: the Copernicus Atmosphere Monitoring Service (CAMS), through Open-Meteo. Measured values, such as those of a station or a buoy, keep their labels.

## [1.152.2] - 2026-12-31

### Fixed

- **`compare_models` no longer says `Agreement: Good` when the rain amounts are far apart.** The word looked at the temperature and at whether it rains, not at how much, so a day with 1.30 to 21.20 mm read `Good`. When all models predict precipitation, and the highest amount is at least three times the lowest and at least 5 mm (0.2 in) more, the day now reads `Moderate — precipitation amounts differ widely`. The first line counts such a day as moderate.
- **`ensemble_spread` and `compare_models` explain light rain.** An answer could say `0 of 50 members (0%) produce measurable precipitation` and `42% rain` on the same day, because an amount under 0.25 mm (0.01 in) does not count as measurable. The precipitation line now adds how many members or models that is, for example `21 show rain or snow of less than 0.25 mm, not counted here`, when it is at least a tenth of them.

## [1.152.1] - 2026-12-30

### Fixed

- **US alert times follow the 24-hour clock.** With `WEATHER_TIME_FORMAT=24h` or metric units, the times of US alerts in `get_alerts` still read `Dec 31, 2026, 9:00 PM CST`. They now read `Dec 31, 2026, 21:00 CST`. The same goes for the end time in the life-threatening alert banner of `get_forecast`, `get_current_conditions` and `get_weather_summary`, and for the alerts in that summary, which also follow `time_format` and `units` of the call. The 12-hour text is unchanged, and so are times inside the text that the National Weather Service wrote.

## [1.152.0] - 2026-12-30

### Changed

- **`get_forecast` describes the sky of the whole day.** On the Open-Meteo daily forecast, one overcast hour made a day read `Overcast`, also when the sun shone for most of it. `Clear sky`, `Mainly clear`, `Partly cloudy` and `Overcast` now come from the day's mean cloud cover, and the word is never brighter than the day's sunshine allows, so a clear night does not hide a grey day. Fog, rain, snow and storms read as before. The same goes for `get_weather_summary`. The hourly forecast, `compare_models`, `ensemble_spread` and past weather are unchanged.
- **`get_weather_summary` names the hazards beside the counts of warnings.** In Europe, Canada, Japan and the countries with a national CAP feed, the summary gave only numbers and colours. A line such as `**By hazard:** Frost: 26 | Wind: 11` now stands beside them, with the publisher's own names and the most severe first. A character in a name that would format its neighbours or look like an all-clear is replaced or left out. `get_alerts` has it at `detail: "summary"`. Every count, note and ✅ is as before.
- **`get_alerts` says where to look in a place that it does not cover.** The answer now has a link to the World Meteorological Organization's map of official warnings, and says that an empty map is not an all-clear. This includes overseas places such as Réunion, where the link to the place's own service stays first, places that Google does not cover, and points that the US National Weather Service refuses.

## [1.151.0] - 2026-12-30

### Added

- **A measured reading for places in South Tyrol (Italy), with no key.** `get_current_conditions` gave model values only there. The default answer now ends with the latest temperature and humidity of one nearby station of the Autonomous Province of Bolzano – South Tyrol, with its distance, elevation and age. A place in Trentino, Belluno or Lombardy near the border of the province can get it too, for example Trento from Salorno, 19 km away; the heading says whose station it is. The places that had such a reading already have the same answers as before.
  - **Which station.** The nearest one within 25 km that is within 200 m of the elevation of your place, with a reading at most 60 minutes old. The stations stand from 212 m to 3,399 m, but on many slopes and passes none is near enough in height.
  - **No wind and no precipitation.** The province does not say what time these values cover, so they are not shown. It calls its values raw and not validated, and the answer says that they are not checked.
  - Outside these places, Italy has no such section. A missing section says nothing about the weather.

## [1.150.1] - 2026-12-30

### Fixed

- **`get_marine_conditions` and the US gauges of `get_river_conditions` follow the 24-hour clock in all their times.** With `WEATHER_TIME_FORMAT=24h`, or with `WEATHER_UNITS=metric` and no clock setting, the time of the report, tides, water level, water temperature, buoys, rip current issue time and US river gauges still read `4:00 PM`, in one marine answer beside wave ranges such as `12:00 – 17:00`. They now read `16:00`. Text quoted from the NWS, such as a rip current headline, stays as published. The 12-hour text is unchanged.
- **A place that an Open-Meteo model does not cover is named as that.** For waves at 85° S or river flow in Antarctica, the answer told you to check your coordinates and a date range, although both were right. It now says that Open-Meteo has no data for this place, and that this says nothing about the conditions there.
- **`get_current_conditions` in Slovenia keeps its measured section while ARSO rewrites its station list.** For about four of every ten minutes ARSO's list holds only a part of its stations. A server that had just started then often showed no `## Measured nearby` section, or a station farther away than the nearest one. The server now has a copy of the list (104 stations) and uses it for the stations that are missing. The readings still come from ARSO at the time of the question.
- **`get_historical_weather` for today uses the right clock near a border between two time zones.** Before UTC reaches the date of the place, the hours were on the clock that this server finds for the point. Near some borders that is the neighbour's clock: in Tornio (Finland) one hour off, and in Xinjiang (China) two hours off from the answers for every other day. For such places the server now asks the archive for its time zone first. That is one more small request, kept for a day. If it fails, the hours stay on the former clock. Today is also no longer refused as a future date there while the server's own clock is still on the day before (up to two hours a day in Xinjiang). In all cases the `Timezone` line names the clock. Elsewhere the answers and the number of requests are unchanged.
- **`get_forecast` no longer warns about an hour that is over.** The heat and frostbite lines of today named the worst hour of the whole day, so an afternoon forecast could read `wind chill -23°F around 9:00 AM`. The line is now for the worst hour still to come. When no hour to come passes a band, the line stays and ends with `That hour has passed.` When an hour still to come has no data, it says that a worse hour is possible. The lines of other days are unchanged.
- **`get_forecast` no longer calls snow showers rain.** Open-Meteo counts the water of snow showers in its shower amount and again in its snow amount. A day at -3 °C in Sapporo read `snow 3.9 cm, rain 2.20 mm` and now reads `snow 3.9 cm`. The same goes for `get_weather_summary`.
- **`get_river_conditions` no longer calls a change over many days a trend.** Some US gauges report only now and then, and a line could read `↗ rising (+11.7 ft / 458h)`. When the two readings are more than 24 hours apart, it now reads `(+11.7 ft since the reading before it, 19 days earlier)`. When a gauge has no current reading and its newest one is over 6 hours old, the trend line gives the time of that reading.
- **`get_current_conditions` says `Clear below 12500ft`, not `Clear at 12500ft`.** The height is how far up the station's sensor looks.
- **`get_marine_conditions` no longer speaks of distant swell where there is none.** A flat river with waves of 0.0 m read `Conditions dominated by swell from distant systems.` That text now needs a swell period of 8 seconds or more. With a shorter or unknown one it reads `Conditions dominated by swell.`, and with both heights at 0.0 it is left out.
- **`get_air_quality` gives the elevation in your unit.** It was in metres also on a server set to miles. The summary follows the units of the call.

## [1.150.0] - 2026-12-30

### Security

- **`ws` is now 8.23.4 in the lock file, the bundle and the container image.** The default lightning feed does not use it: `mqtt` needs it only when `BLITZORTUNG_MQTT_URL` names a WebSocket broker. Versions before 8.23.2 let the other side of a connection stop the process or fill its memory (GHSA-w7p6-25gg-jppr, GHSA-rx28-c24h-x234). An npm install made since 9 December 2026 can already have a corrected version

### Fixed

- **`get_river_conditions` counts US forecast points that have a flow and no stage.** In a series that gives stages, NOAA can send a point with the flow alone. Such a point was left out without a word, also when its flow was at a flood level. A line now counts it and names the highest level, by the flow: `1 forecast point has no stage and is not listed. That is not an all-clear. Its level: Dec 27, 2026, 7:00 AM, 14000 cfs 🟠 MINOR.` When NOAA gives no level to compare a flow with, the line says that the server could not compare it. Points whose time has passed have a line of their own. This is at `detail="full"`, where the series is shown.
- **`get_air_quality` follows the 24-hour clock in its forecast.** With `WEATHER_TIME_FORMAT=24h` the 6-hour periods and the hours of strong sun still read `6 PM – 11 PM`. They now read `18:00 – 23:00`, and with the minutes in places with a part-hour offset, such as `18:45 – 23:45` in Nepal. The 12-hour text is unchanged.
- **`get_marine_conditions` follows the 24-hour clock in its wave ranges.** With `WEATHER_TIME_FORMAT=24h` the 6-hour wave ranges still read `12 AM – 5 AM`. They now read `00:00 – 05:00`. The 12-hour text is unchanged.
- **`get_marine_conditions` no longer says "may be distant" about the requested place itself.** On the Great Lakes and at some US bays, the line `the nearest covered water body, which may be distant from the requested point` stood above every NOAA answer, also for a point on the water whose own values follow. It now stands only when the National Weather Service does not say that the point is on the water.

### Changed

- **The pressure says which one it is.** Two kinds of pressure had the same name, `Pressure`. US stations and airport reports (METAR) in `get_current_conditions` give the altimeter setting, which now reads `29.79 inHg (altimeter setting)`. Past weather from US stations and all current and past values from Open-Meteo are sea-level pressure, which now reads `29.77 inHg (sea level)`. An airport report with both reads `1015 hPa (altimeter setting; sea level 1016 hPa)`. The same goes for `get_weather_summary`. The buoy in `get_marine_conditions` now reads `Sea-Level Pressure`. The numbers are the same as before.
- **`get_marine_conditions` names the wave period of the National Weather Service as it does.** `Wave Period: 14.0s` beside the height of all waves together could be read as their average. It is the period of the main waves, mostly the swell, and now reads `Primary Wave Period: 14.0s`. A buoy off San Francisco had 14 seconds for its strongest waves and 8.9 on average. The number is the same, and so are answers from Open-Meteo.
- **`get_air_quality` says what the US smoke amounts are.** The note below them now has: `Each amount is the state at the time given, not an average over the hour or the day.`

## [1.149.0] - 2026-12-30

### Added

- **Measured past weather from stations in Japan, with no key.** For a place in Japan, `get_historical_weather` now ends with the daily high, low and precipitation measured at stations of the Japan Meteorological Agency (JMA), below the model values. High and low come from one station, and precipitation from its own nearest one, within 25 km and within 200 m of the elevation of your point.
  - The days are calendar days in Japan, and values run through yesterday there.
  - The dates up to yesterday must lie in three calendar months at most. JMA has these values as one web page for each station and month, and the server asks for six pages at most, one a second.
  - Main stations go back to 1991 and the other automatic stations to 2010. JMA measured in other ways before.
  - Less than 0.5 mm reads `trace` at a main station. The other stations do not tell it from a dry day, and the answer says so. A value that JMA does not trust reads `no value`.
  - JMA receives the numbers of a station and its area, a year and a month, never your place.

## [1.148.0] - 2026-12-30

### Added

- **Measured past weather from stations in Canada, with no key.** For a place in Canada, `get_historical_weather` now ends with the daily high, low and precipitation measured at climate stations, from Environment and Climate Change Canada (ECCC), below the model values. It works for dates from 1940 to yesterday, where a suitable station is near.
  - The station is at most 25 km away and within 200 m of the elevation of your point. The answer shows its name, distance and elevation. Precipitation can come from another station than the high and low.
  - The days are ECCC's climate days. At automatic and airport stations they run from 06:00 UTC to 06:00 UTC on the next day, and the answer says so. For other stations it says that the hours are not known.
  - A trace of precipitation reads `trace`. A missing value reads `no value`, and so does an amount that ECCC marks as uncertain or gives as one sum for several days. The answer counts the days of that second kind, so that they are not taken for dry ones.
  - **Close to the US border,** in Windsor, Sarnia, Niagara Falls or Sault Ste. Marie, the section needs a city name or a saved place that carries the country. With plain coordinates there, the answer is unchanged, and so are all answers for the US.
  - ECCC receives a station number and dates, never your place.
- **Measured past weather from stations in Estonia, with no key.** For a place in Estonia, `get_historical_weather` now ends with the measured daily high, low and precipitation from the Estonian Environment Agency, as it already does in nine other countries of Europe and in Greenland. High and low come from one station, and precipitation from its own nearest one, within 25 km and within 200 m of the elevation of the place.
  - It works for ranges that start on 1 May 2009 or later. Before that date, the agency's precipitation covered other hours of the day, and its data does not say so.
  - Values run through yesterday. A day covers 18:00 UTC on the day before to 18:00 UTC on the date.
  - The agency corrects some amounts early in the next month and keeps the first one beside it. This server shows the later one. The agency's own web page can still show the first.
  - No coordinate is sent, only station codes, years and months.

## [1.147.1] - 2026-12-30

### Fixed

- **`get_river_conditions` counts US forecast points with an impossible time.** A point of NOAA's forecast series with a time before the year 2000 was left out without a word, also when its value was at a flood level. The line for points without a usable time now counts it and names the highest flood level: `1 forecast point has no time that this server can use and is not listed. That is not an all-clear. Its level: 🔴🔴 MAJOR.` The same line stands for times that cannot be read, which had no "not an all-clear" before. When such a point is at a flood level, NOAA's `Forecasted Category: NO FLOODING` of that gauge has ⚪ in place of ✅, and the highest such level is said beside it at every `detail`, also when no category is shown or a lower one is. A point with a flow and no stage is compared with NOAA's flow levels. When a point has no level, none that can be known or none above NOAA's own category, `summary` and `standard` say `1 forecast point has no time that can be used; not an all-clear`, and the ✅ goes when the level cannot be known. Not seen in real data so far.
- **`get_aviation_weather` starts the line of a SIGMET that it could not test with its own word.** The line began with the region's name as the feed sends it, so a name such as `1. North` could open a list inside the list. It now reads `- Region 1. North, TURB, series X`, as the line of a SIGMET that starts later already did.
- **`get_lightning_activity` no longer prints a strike rate that is too low just after a start.** The strikes were divided by the whole time window, also when the server had watched the place for a few minutes only. The rate is now that of the watched minutes and says so: `0.33 strikes/minute in the 6.0 minutes watched`, where it read `0.03 strikes/minute`. Before one watched minute, and where a gap makes the count uncertain, it reads `at least …`. The line `Active Thunderstorm` uses the same rate, so it can now say Yes where it said No, never the other way round. One or two strikes alone cannot cause that. The safety level does not depend on the rate and is unchanged.
- **`get_space_weather` says what an aurora chance at the equator is worth.** NOAA's grid can give a few percent right at the equator, so Quito could read `8%`. The number is NOAA's and stays. Within 5° of the equator a line under a number above 0 now says that aurora is not expected overhead there, so the number is no sign of aurora.
- **`get_forecast` and `get_historical_weather` say when hours are missing from the hourly data.** If the source leaves out whole rows, a highest or lowest value can be wrong, and nothing said so. The hourly forecast now has a line above its rows (`Hours are missing from this list: …`). A missing first or last hour or day counts too. The days concerned are marked in its snow and freezing level block and beside the heat and cold lines, also in the daily forecast (`a worse hour is possible`). Hourly past weather has a line above the strongest gust and the snow on the ground. Answers from complete data are unchanged, on days with a clock change too. Not seen in real data so far.

## [1.147.0] - 2026-12-30

### Fixed

- **`get_historical_weather` says when a US station is read in the morning.** Many volunteer stations are read once a day, often at 7 or 8 AM, so the high at a date is most often that of the day before. The official daily record showed such values with no word about it. A line now gives the hour of the reading: `This station is read at about 7 AM local time, for the 24 hours before the reading, not for a calendar day. A high from a morning reading is most often that of the day before the date.` When the high and the low are read at different hours, or an amount covers several days, the line is worded for that. The values are unchanged, and a station that is read at midnight has no such line.
- **`get_historical_weather` names the local date of a US storm report from the night.** The day of these reports ends at 12:00 UTC on the next date, so a report from 3:59 AM on December 13 stood under `2026-12-12` with the clock time alone. It now reads `09:59 UTC (3:59 AM CST on Dec 13)`.
- **`get_historical_weather` finds the US storm reports from the first hours of the first date.** They are in NOAA's file of the day before, so a request for December 13 alone said `No storm reports within 25 miles` with a hail report from 3:59 AM on that date in the other file. That file is now read too. Its reports from after local midnight stand first, under a heading of their own, and so does a line when it could not be read. The sentence for December 13 then speaks only for the hours from 12:00 UTC on, also when it is a later date of the range. The times and dates of the reports are now on the same clock as the rest of the answer, also at places near a time zone border where the two differed. Where that clock is one fixed offset, the time reads `12:30 AM UTC-7`. A file with rows that could not be read, or with too many reports to list, is asked for again after 15 minutes at most, so that a corrected one is seen. An answer with nothing to add is unchanged.
- **`get_marine_conditions` says that an ocean current's direction is the way the water flows.** Waves and wind are named by where they come from, and a current by where it goes. The answer printed both alike, so `Direction: N` under the Gulf Stream could be read as a current from the north. It now reads `**Direction:** N (356°), the way the water flows`. The number is the same as before. When the model gives a speed of 0, the direction is left out: `0.00 m/s` toward the east says nothing.
- **`get_river_conditions` no longer prints a small flow in the US as no flow.** A forecast of 4 cubic feet per second now reads `**Forecasted Flow:** 0.00 kcfs (4 cfs)`, as the observed flow already does; before, it read `0.00 kcfs`. A flow under half a cubic foot per second, observed, forecast or of a historic crest, reads `(0.4 cfs)` or `(under 0.1 cfs)`, no longer `(0 cfs)`. Every other flow is unchanged.

## [1.146.0] - 2026-12-30

### Added

- **A Flash Flood Emergency in the US sets off the life-threatening alert banner.** NWS marks its most deadly floods with the damage threat `CATASTROPHIC` in a flash flood warning, and lists the severity of all flash flood warnings as `Severe`, which gives no banner. Such a warning now stands above the forecast, the current conditions and the summary. This follows the documents of NWS: no real message of this kind has been seen here yet. An ordinary flash flood warning gives no banner, as before, and no other banner changes.

### Fixed

- **`get_space_weather` shows a coming day of which NOAA's file lacks some hours.** Such a day was left out without a word, also when a known period of it was at Kp 8. It now has the highest known value as a lower bound: `at least Kp 8.00 — G4 (Severe) (incomplete day: NOAA's file gives 3 of its 8 periods; the others are not known)`. A day without any value that stands before a day with some reads `no predicted Kp in NOAA's file — not an all-clear`. Answers from a complete file are unchanged, unless the single period of the next day at its end is a storm, which is then shown.
- **`get_river_conditions` counts US gauges that it cannot read.** A gauge in NOAA's list with no name, place or status was left out, and only the log said so. A line above the gauges now counts those within the radius: `⚪ **Not shown: 2 gauges within 50 km that this server cannot read in NOAA's list. That is not an all-clear.**` The other gauges of such an answer have no ✅, because the missing one could be the one in flood. Answers from a list without such a gauge are unchanged.
- `get_agricultural_weather` no longer lists `wind_speed_unit`, `pressure_unit`, `distance_unit` and `time_format`. They had no effect there. A call that still sends one gets the same answer as without it, also when the value is not a valid one.

## [1.145.0] - 2026-12-30

### Added

- **Measured temperature, humidity and wind from a nearby weather station in 48 more countries, with no key.** Below the model values, `get_current_conditions` now shows the latest report of one station of the national weather service, as it already does in 14 places in Europe and Greenland. The new countries are Algeria, Argentina, Bangladesh, Belarus, Belize, Brazil, Bulgaria, Chad, Chile, China, Colombia, the Comoros, Costa Rica, Côte d'Ivoire, Djibouti, Eswatini, Ethiopia, France, Ghana, Honduras, India, Indonesia, Iran, Japan, Kazakhstan, Kenya, Kyrgyzstan, Mali, Mexico, Morocco, Namibia, New Zealand, Nigeria, Pakistan, Paraguay, Peru, the Philippines, Poland, Russia, Serbia, South Africa, South Korea, Tanzania, Thailand, Ukraine, Uruguay, Venezuela and Zambia.
  - The station is at most 25 km away, within 200 m of the elevation of your point, and its report is at most 2 hours old. The answer shows the distance, the elevation and the age.
  - The reports come through the World Meteorological Organization's information system (WIS2), from a server of Environment and Climate Change Canada. It gets a box of about 26 km around your point, never the exact place.
  - **Many places have no such section, and that says nothing about the weather.** Some countries, Russia, India and China among them, publish only every three hours, so the section can be missing for part of that time. In Colombia most stations send no temperature.
  - Precipitation is not shown. Wind is shown only when the report says that it is a 10-minute average.

### Fixed

- **`get_marine_conditions` printed ocean currents 3.6 times too fast.** Open-Meteo sends the speed in km/h, and the server printed the number as m/s. A current of 5.8 km/h off Miami read `5.80 m/s (11.27 knots)`; it now reads `1.61 m/s (3.13 knots)`. The server now reads the unit from the answer. If the answer names no unit that the server knows, the speed is left out and the direction stays. A negative speed is left out too. Wave heights, wave periods and directions were always right. The example in `examples/boating-and-marine.md` had the same error and is corrected.
- **The air quality forecast no longer says `UV 0 (Low)` for a day whose data ends before sunrise.** The model's data often ends in the night or morning of the last day, and the heading then showed the UV of the dark hours as the peak of the day, in summer too. Such a day now reads `UV not known (data incomplete)`. When the known hours already reach 3, the number stays and says that it can be more: `UV 9 (Very High) or higher (data incomplete)`. Days with complete data are unchanged.
- **The advice for a low UV index no longer says "You can safely stay outside."** It stood in the same answer as "Everyone should avoid all outdoor exertion" when the air was hazardous. It now speaks of the sun only: `No protection required against the sun at this hour. This is about UV only, not about the air or the weather.` This is in `get_air_quality` and `get_weather_summary`.
- **`get_lightning_activity` says when the newest strike is not in its list.** The list under "Recent Strikes" has the 10 nearest strikes (25 with `detail="full"`). In a long time window all of them can be old while new ones fall a little farther away, and the list then looked like a storm that has passed. A line above it now gives the newest: `Nearest first. The newest of these 40 strikes is not listed: 1.0 minutes ago, 7.5 km away.` The safety level was right and is unchanged.
- **`get_space_weather` no longer hides the strongest alert of the day behind newer, smaller ones.** The list of the last 24 hours shows the 10 newest messages. On a busy day an alert for K-index 8 could be cut while every listed one was at 5. The last line now names it: `- and 3 more, among them: ALERT: Geomagnetic K-index of 8, 9- (threshold reached 2026-11-30 04:10Z)`. The same holds for proton events and X-ray flares; a summary counts by its measured peak, which the line then names: `SUMMARY: X-ray Event exceeded X1, measured X9.0`. The conditions now and the watches and warnings were not affected.
- **The air quality forecast says when hours are missing inside it.** A 6-hour period with one known hour of six read like a complete one, and a period with none was left out without a word. They now read `US AQI 40 (Good); 5 of 6 hours missing` and `not known (hours missing)`, and the closing line counts only the hours that have a value. When the source leaves out whole hours, or sends a time that cannot be read, one line says that hours are missing, every AQI peak reads `or higher`, a low UV reads `not known`, and the answer is not kept for the next call. Not seen in real data so far.
- **`get_river_conditions` names US gauges in flood that are not among the nearest ones shown.** The answer shows the nearest 5 gauges (25 at `detail="full"`) and only counted the others. So five gauges with `✅ NO FLOODING` could stand above the words "2 additional gauges found", while one of the two was in major flood. A line above the gauges now names those that NOAA gives a category of ACTION or higher, now or in the forecast: the worst first, with distance and category, at most 5 (10 at `full`), and a count by category for the rest. An old reading and a passed forecast time are said. So is a category that NOAA sends with no level or flow, with no time, or with a time that is still ahead. A category that cannot be read or is not known has a line of its own, which is not an all-clear, also when the gauge's other category is known. With no such gauge that line is not there. The gauge's own block now says such a category too: before, one with no level or flow was left out. A reading with a time that is still ahead is no longer called current, and its `NO FLOODING` has no ✅.
- **`get_alerts` in Canada shows the most severe warnings when there are more than the limit.** Environment Canada sends one entry for each forecast zone, and the list was sorted by type and then by time alone. In a storm a Red warning for the zone of your own point could stand behind ten newer Yellow warnings of the zones around it, and was then only counted. A list that is longer than the limit (10, or 25 at `detail="full"`) is now sorted by type, then by Environment Canada's colour (Red first), then the warnings for the zone of the point, then the newest. The warnings that the earlier order put within the limit are still shown with their text, after those, under `**More alerts:**`. Places that are then free, up to twice the limit, go to those of the rest that are more severe than the mildest one shown. So a list shows at most 20 alerts, or 50 at `full`, and one whose alerts are all of one type and colour is as long as before. A type with spaces around it has its sign again. The line for the rest names their colours: `…and 2 more alerts (2 Yellow)`. At `summary` a line `**By colour:**` has the number of each colour. A damaged time in one warning no longer takes the whole answer away; the time is left out. A list that is shown whole keeps its order.
- **`get_aviation_weather` lists a SIGMET that is issued and starts later.** One whose area contains the point and that starts in ten minutes was left out, and the answer said `No SIGMET contains this point.` It is now listed under `**Issued and not valid yet:**` with its start, and the sentence then speaks of now: `No SIGMET that is valid now contains this point.` One whose area cannot be read, or that has no end after its start, is named with its start, at most 5 of them (10 when their end cannot be read). They have a list of their own, so they never push out the name of a current one, and neither does one that begins while the answer is made. A start that is still ahead has its seconds when they are not 0. The time is now read after the last request, not before the first.
- **`get_wildfire_info` uses the lower containment when the two US lists disagree.** NIFC publishes a fire in a list of outlines and in a list of incidents, and one can lag behind the other. A fire 4.4 km away with 100% in the first and 40% in the second gave "All fires within radius are 100% contained." The lower figure is now shown and sets the danger level. When a fire that set the level before gives way to such a nearer one, it is still named, with a note when its distance is to the reported point of origin.
- **The life-threatening alert banner names the end of the danger, not the end of the message.** NWS gives a warning two times: `expires`, when the message ends or is renewed, and `ends`, when the danger ends. The banner showed the first, which can be hours or days too early. It now shows the later of the two. When one is missing or cannot be read, the other is used. When the banner appears is unchanged.
- **`get_alerts` in India and Colombia gives no all-clear when a warning ends later in its other language.** Both publish a warning in two languages, and the answer shows the English one. If the other text has a later end, the warning now counts as not loaded after the English end. None of the 82 documents checked on 30 December 2026 has two ends, so today's answers are unchanged.
- **Hourly answers from Open-Meteo now say which hour the rain belongs to.** Open-Meteo gives rain, its chance, snowfall and gusts for the hour that ends at the time shown, so `2:00 PM` means 1 to 2 PM. The hourly forecast and hourly past weather did not say so, and it read as rain from 2 PM on. A line above the rows now says it. No number has changed. In hourly past weather, the strongest gust reads `in the hour to Jul 1, 2025, 6:00 PM`.
- **Hourly past weather in India, Nepal, Adelaide, Newfoundland and other places with a part-hour time zone.** The rows and the hour of the strongest gust stood 30 to 45 minutes too early. They now read `5:30 PM` in place of `5:00 PM`, as the hourly forecast there already does.
- **The 15-minute rain forecast (`granularity: "minutely"`) no longer shows rain up to 15 minutes late.** Open-Meteo gives the amount of the 15 minutes that end at a time, and the server showed it as the 15 minutes that start there. So a shower from 8:45 to 9:00 PM stood at `9:00 PM`, and the first row was already over. Each row is now named by its start, the first row is the quarter of an hour that is running, and the two hours are complete, also when the answer comes just after a quarter ends. The hourly chance names its hour: `7:00 PM–8:00 PM: 59%`, with both clocks across a clock change: `1:00 AM MDT–1:00 AM MST: 60%`. A damaged answer is an error and is not kept, so the next call asks again. MET Norway's radar forecast in the Nordic countries was right and has not changed.
- **Airport reports (`source: "metar"`) are found in the far north, in the far south and over the date line.** The search box became narrower towards the poles, so at 79° N the answer said that the nearest station was more than 155 mi away, with Longyearbyen at 91 mi. Suva was not found from the other side of the date line. Every station within 155 mi (250 km) is now found.
- **An old airport report no longer hides a fresh one near by.** When the nearest station has not reported for more than 90 minutes, the server looks once more and takes a fresh report from within 62 mi (100 km). Before, the answer could say that no station near by had reported more recently when one had. A wider search that fails or brings a damaged report no longer counts as complete: the report at hand is shown, and the answer says that the search was not complete. One damaged report no longer hides the good ones beside it. A fresh report from more than 62 mi away no longer hides an older one near by.
- **When MET Norway stands in for another forecast, today's values say from which hour on they count.** Its forecast starts at the running hour. In Tokyo at 8:10 PM the high of the evening, 16°C, stood as the high of a day that had reached 20°C. The day now has the line `Only for the hours from 8:00 PM on, not for the whole day.` A day of 25 hours, when the clocks go back, is measured by its real length.
- **The storm outlook line for the US (SPC) no longer loses the minutes of its start.** The outlook of 1630 UTC starts at 11:30 AM in Dallas, and the line said `11 AM`. The 24-hour clock was right.
- **A very small amount of rain or snow no longer reads as none.** An hour or a day with 0.1 mm printed `Precipitation: 0.00 in`. It now reads `under 0.01 in`, in the forecasts from Open-Meteo and MET Norway and in past weather. Snowfall in past weather has the same cure (`under 0.1 in`), and so have the agricultural table, the list of the models with `compare_models`, and the annual mean of the climate trend.
- **A calm no longer has a wind direction.** A weather station reports calm as direction 0 with speed 0, and current conditions printed `N (0°) at 0 mph` or `0 mph from 0°`. The line now reads `calm`.
- **Growing degree days are no longer 0 when nothing is known.** When the model or the archive gave no usable day, the total read `0 °F-days (0 of 7 days)`. It now reads `not available (0 of 7 days)`, the total in the table is a dash, and the projected total is left out when one of its two parts has no usable day.
- **A dry river bed that floods is no longer called "minor local drainage".** Outside the US, Great Britain and Canada, `get_river_conditions` chose the place on the river by the mean of the past 31 days. A wadi with 300 m³/s today and 450 tomorrow stood under the words `minor local drainage — no significant river within ~8 km`, or was not shown at all because a trickle beside it had a higher mean. When no river ran near by in the past 31 days, the highest value from today on now decides, and a line gives that value and its day. Where a real river is near, it is still the one shown, and one line names a second channel that rises sharply. These are model values, not flood levels.
- **River answers measure the distance to the channel from your point.** It was measured from the center of the model cell, some km away, but the text said "of requested point". A mean with missing days now says how many of the 31 days it has.
- **River answers from the model use the local date after midnight.** An answer that was stored before midnight could give yesterday's day as the current one. It is now read by the date at the place, and asked for again when none of its days is left. When a part of the model's answer is damaged, the rest is still used, and the answer says so instead of `No river data`. The note on forecast days with no ensemble median now says `no median`, no longer `no values`, because another value for such a day can stand above it.
- **No more fire risk rating without a measurement.** Where the National Weather Service gives no fire index, `get_current_conditions` with `include_fire_weather` printed a "Seasonal Fire Risk" that came only from the month, the region and the humidity: `Low` in Los Angeles in January at 8 % humidity. It now says that NWS gives no index there, and that this says nothing about the fire risk.
- **Current precipitation outside the US names its period.** The amount stood as `Current: 0.02 in`. It is the total of the last 15 minutes, and the line now says so. When the answer states no period, none is named.
- **A difference of 0 from the climate normal reads `near normal`,** not `+0°F (warmer than normal)`.
- **A calm at a weather buoy reads `calm`,** not a wind from the north at 0.0 knots.
- **Hourly past weather says when precipitation is not known.** An hour with no value looked like a dry hour. The header now counts such hours.
- **`get_air_quality` no longer shows yesterday's pollen as today's.** With a Google pollen key, an answer is kept for up to six hours. When you asked in the evening and again after midnight, the second answer still had the value of the day before, with the words "for today". The server now asks Google again after midnight in the time zone of the report, so that evening and the next morning use two lookups of your free allowance instead of one. A report that is still being made at midnight has no pollen section; ask again for the new day.
- **`get_forecast` no longer speaks of a polar day in London, Paris, Berlin or Vancouver.** With `include_astronomy`, summer days on which it never gets fully dark said "none (polar day)" for that twilight, although the sun sets there. They now say "none (it does not get dark enough)". The words "polar day" stay for days on which the sun does not set. In the far north and south, a few winter days on which a twilight does not come because the sun stays too low also said "polar day"; they now say "none (polar night)".
- **Usage analytics, which are off unless you switch them on:**
  - The hour in an event is now a full hour in UTC. On a computer in a zone such as India or Nepal it ended in 30 or 15 minutes, which showed the time zone.
  - An answer that is an error because every source failed now counts as a failed call. No text of the answer is sent.
  - The log no longer warns about too many sends in an hour when there were not too many.
- **`get_weather_imagery` no longer calls the radar global or a blank place dry.** RainViewer has data only where it receives a weather radar, and a blank tile can mean no rain or no radar. The text, the note beside a composite map and the tool description now say so, with RainViewer's own words on the open ocean and the polar regions.
- **`get_weather_imagery` gives the age of the radar picture.** From 30 minutes it says that the picture is old and does not show the present state, and the heading no longer says "Current". A time that is ahead of the clock is named. The text, the animation and the map speak of the same newest frame, chosen by its time, and the age is read after the map is made. The lead time of a forecast frame counts from that frame too. When RainViewer's list is old, its forecast frames are no longer taken for observed ones. Beyond 85.05° latitude the note no longer says that the marker is at the requested location.
- **`compare_models` and `ensemble_spread` no longer read missing values as agreement.** With no precipitation amount from the models, the answer said "Good across all days" or "High". When no more than half of the models or members give an amount, the word is now for temperature only, and the answer says that precipitation is not known. A missing low, wind or weather condition is named; missing conditions read as "Clear (0% of members)" or "mixed conditions" before. A day with a temperature from no more than half of the members has no confidence word. All counts of the ensemble are out of the same members, also when the source leaves a member out for one value, and a share of the weather conditions says when only some members gave one. An ensemble whose first member has no daily high is no longer refused. For the models, only amounts from those that gave a daily high count for the word, and the short view no longer shows the condition of the reference blend as that of the models.
- **A place row without a name or a position no longer ends a place search.** A position such as `12oops` is no longer read as 12. Such rows of Nominatim, Open-Meteo and the US Census are left out. When a source sends only such rows, the next source is asked.
- **`search_location` names the kind of place correctly.** A country and a city from Nominatim both read "First-order administrative division". They now read "Country" and "City".
- **The tool descriptions that an assistant reads say what the tools do.** An assistant sees only these texts, and some of them were wrong:
  - `get_weather_summary` said that `detail` is "standard" when it is left out. It is "summary".
  - `get_lightning_activity` named four safety levels and not the fifth answer, "unknown", for a feed that is down or silent. The text now also says that the time window does not reach back before the server began to watch the area.
  - `get_wildfire_info` asked to be used for "wildfire smoke", but it has no smoke data. It now names `get_air_quality`.
  - `get_river_conditions` promised gauges in all of Great Britain. The Environment Agency has them in England and near its border. The measured gauges in Germany, France, Sweden, Czechia, Switzerland and Latvia are now named.
  - `get_forecast` did not say that `ensemble_spread` cannot go with `compare_models`, nor that `source: "noaa"` is for daily and hourly forecasts only. Both are errors.
  - `get_agricultural_weather` now asks for `temperature_unit` beside `base_temperature`: `10` alone is 10 °F with the default units.
  - `get_marine_conditions` says that NOAA's answers (the Great Lakes and some US bays) have no daily forecast, `get_weather_imagery` that satellite is never animated, and `search_location` names all of its sources.
  - The numbers of days and rows are declared as whole numbers, because a fraction was always refused.
- `save_location` says that the coordinates were not used when a `location_query` is given too.
- The normal precipitation says that it is for one day.
- `get_agricultural_weather` names the year in the season lines when the season crosses a year.
- The seasonal outlook no longer lists a month that has ended at the place.

## [1.144.2] - 2026-12-30

### Fixed

- **`get_weather_summary` no longer loses a European warning without a word.** When a part of the alerts cannot be read, the summary asks again later in the same call and shows one of the answers. A MeteoAlarm warning that only another of those reads had was then missing: for example, its document failed at the later read, or MeteoAlarm's short list took the place of the full one. The answer now names each such warning in one block, with its level, area, time of issue and end (five at most, the highest level first; the rest are counted, with their highest severity when it is above that of the five). The block says that the warning may be over, changed or replaced, and that this is not an all-clear. So a warning that was cancelled between two reads is named too. Where the answer has a ✅, the block stands directly above it. Nothing else in the answer changes, no request is added, and `get_alerts` is the same as before.

## [1.144.1] - 2026-12-30

### Fixed

- **A damaged area file can no longer hide an Indian warning.** India's SACHET publishes the area of each warning as a separate file. When a number in such a file was cut in two by certain XML marks, the server joined the parts, and the result could be a closed area in a wrong place. A person inside the real area could then read "no active warnings". The same could happen when a file had a second area in a place where the server did not look. Now such a file never leaves a warning out: the warning stays in the list at country level. It is always shown there and does not count against the limit of 10 or 25 warnings, so no other warning loses its place. None of the 15 files recorded on 30 December 2026 has this damage, and the answers from them are unchanged.

## [1.144.0] - 2026-12-29

### Added

- **Measured past weather for Denmark, Greenland and Slovenia, with no key.** `get_historical_weather` now ends with the daily high, low and precipitation measured at stations near the place, below the model values, as it already does for Germany, Austria, Belgium, Czechia and Finland. The values are from the Danish Meteorological Institute (DMI) and the Slovenian Environment Agency (ARSO).
  - **Denmark and Greenland: only values that the station itself measured.** DMI replaces missing and wrong values with estimates and does not mark them. So the server also reads the station's hourly measurements and shows a daily value only when they are complete and give the same number. Other days read `no value`. Values go back to about 2011 in Denmark; in Greenland few stations go back to 2006.
  - **Slovenia: back to 1961 in the larger towns, and to 1955 in Ljubljana.** The high and low of the last two days are usually still missing.
  - The Faroe Islands have no such section, because the hours of DMI's daily values there do not fit its own description.

## [1.143.7] - 2026-12-29

### Fixed

- **`get_alerts` and `get_weather_summary` now match large Indian warnings to your location.** India's SACHET publishes the area of each warning as a separate file, and the files for large states are over our 2 MB limit: 3 of 15 on 30 December 2026. These warnings were shown, but only as "country-level", with the note that they may not affect your location. So a person in Lucknow read that about a severe fog warning that names Lucknow. Files of up to 12 MB are now read, and a warning whose area covers your point is in the first group. No warning is left out because of such a file: when its area does not cover your point, the warning stays in the list, and the answer says so. A warning that is in the first group because of such a file is always shown and does not count against the limit of 10 or 25 warnings, so it pushes no other one out. At most 24 of these files are read for one list, those of the most severe warnings first. While a warning of the list itself cannot be loaded, no such file is read, so that there is time to ask for that warning again. The first call can take some seconds longer.
- **An Indian warning whose area file was replaced and then put back is compared with the new content.** When the file in between could not be read, the old area could answer for up to a day, and it could leave the warning out.

### Documentation

- The documents said that Indian warnings are not compared with your location. They have been since SACHET began to serve the area files in December 2026.

## [1.143.6] - 2026-12-29

### Fixed

- **US rivers: one flood category that cannot be read no longer costs the whole answer.** When NOAA sent a category that is no text, `get_river_conditions` gave an error for all gauges. The gauge is now shown and says that its category could not be read and that this is not an all-clear.
- **US fires: a fire whose map outline has no usable place now takes its reported point from the incident list.** Before, `get_wildfire_info` gave such a fire no distance and no danger level, although the list had its place. A fire that shows as 100% contained stays without a distance, with the line that this is no all-clear.
- **Past weather for recent US dates says when NOAA's reports could not be read.** The answer gives their number in place of reasons that do not apply. If the row limit was reached, it says how to see older ones.
- **Aviation: a G-AIRMET with a date that does not exist (29 February 2026) is named as not tested.** It was read as the next day. When no valid time in the feed can be read, the answer now names the advisories too. Beside such a date, the areas of the next snapshot are still listed, and the answer says that it cannot confirm the feed.
- **Canadian marine warnings: an update time with a date that does not exist is no longer printed as the next day.**
- **A gust of exactly 1.2 times the wind is now shown in the forecast and in the hourly rows of past weather,** as in the current conditions since v1.143.2.
- **A measuring station whose temperature differs by exactly 25 °C from the main answer is no longer left out by a rounding error.**
- **Lightning: the split at 20 kA uses the printed current,** so a strike shown as `20.0 kA` is always counted as in-cloud.
- **Past weather in Czechia keeps its section of measured values in the first days of a month.** CHMI moves the file of the month before to another folder, usually on the 3rd, but later after a weekend (on 5 October 2026). From the 4th on, the server looked only in the new folder, so the section could be missing, for example on 4 January 2027. It now checks where the file is until the 7th. If the file is not where that page says, the other folder is asked once.
- **US river forecasts name a flood level that lies beyond the listed points.** With `detail: "full"` the first 80 forecast points are listed. The line for the rest said only how many there are. It now also names the highest flood level among them and the time for which it is first forecast.
- **A very small river flow in Canada and France no longer reads as no water.** A measured flow under 5 litres a second was printed as `0.00 m³/s`. It now reads `less than 0.01 m³/s`, as in the Swedish, Czech, Swiss and Latvian sections.
- **Swiss avalanche danger on the edge of two warning regions says when one of them could not be read.** The answer showed the level of the other region with no word that the danger may be higher.
- **Documentation:** `SECURITY.md` names the file that `get_forecast` reads for Singapore's two-hour forecast, and `docs/TOOLS.md` names all river sections in two lists where some were missing.

## [1.143.5] - 2026-12-29

### Fixed

- **US current conditions now show the cloud cover in many reports where NWS leaves it out.** NWS often sends a station's report with an empty list of cloud layers, although the raw text of the same report names them. This was so in about 3 of 10 answers for US airports in the week we recorded. The `Cloud Cover` line is then read from that text and says so: `**Cloud Cover:** Overcast at 8005ft (read from the raw text of the same report)`. It appears only when every cloud group in the text can be read with certainty. Reports for which NWS gives the clouds do not change, and neither does any other line: the heat stress line still treats such a sky as unknown. `get_weather_summary` shows the same line.

## [1.143.4] - 2026-12-29

### Fixed

- **`get_weather_summary` loses fewer national warnings when a source fails for a moment.** A warning that was read a few seconds earlier in the same call, and could not be loaded again, is shown since v1.141.1. But when a cancellation or an update of another warning was among those read earlier, none of them was shown. Now only the message that would take another warning away stays out, and the others are shown. The one that stays out is still counted as not loaded.

## [1.143.3] - 2026-12-29

### Fixed

- **Official warnings for the Philippines load again.** PAGASA's web server has had a new certificate since about 25 December 2026, but sends the wrong intermediate certificate with it. `get_alerts` and `get_weather_summary` could then not open any warning and only counted them as "could not be loaded". This package now brings the right public certificate for that one address. The connection is checked as strictly as before, your own certificate settings (`NODE_EXTRA_CA_CERTS`) still apply, and no other source is affected.

### Changed

- **The answers for the Philippines no longer have a green check.** We read 183 of PAGASA's messages from four months, and they were all flood advisories or tropical cyclone warnings. PAGASA also warns of heavy rain, thunderstorms and gales at sea, but we have not seen one of those in this list, so an empty list does not show that no warning is in force. The answer now says so and links to PAGASA's own site, https://www.pagasa.dost.gov.ph/. Every warning in the list is shown as before.

## [1.143.2] - 2026-12-29

### Fixed

- **A measuring station exactly 200 m above or below your place is no longer left out by a rounding error.** The limit always said that 200 m still counts, but a station at 300.6 m for a place at 100.6 m was passed over. This is in the measured station sections of `get_current_conditions` and `get_historical_weather`. A station 200.1 m away is still left out.
- **A damaged file of measured daily values for Czechia is no longer kept for a day.** When the file broke off in the middle of a line, `get_historical_weather` could lack that station for 24 hours. Now it is asked for again at the next call.
- **A damaged answer from the Finnish weather service can no longer turn two numbers into one.** `get_current_conditions` and `get_historical_weather` now treat such an answer as failed. We have not seen one.
- **Current conditions name a gust of exactly 1.2 times the wind every time.** Before, a rounding error decided: a wind of 12 with a gust of 14.4 was shown with the gust, and a wind of 10 with a gust of 12 without it. Every gust that was shown before is still shown. The same now holds for the NWS answer of `get_marine_conditions`.

## [1.143.1] - 2026-12-29

### Fixed

- **US current conditions now name the wind gust in many reports where NWS leaves it out of its decoded values.** It is read from the raw text of the same report, and the line says so: `**Wind:** 21 mph from 320°, gusting to 34 mph (gust read from the raw text of the same report)`. This holds only when the text states the same wind speed and direction as NWS does. A gust that NWS gives is shown as before, and a wind line without a gust still does not mean that there was none. `get_weather_summary` shows the same line.

## [1.143.0] - 2026-12-29

### Added

- **Official weather warnings for Algeria, with no key.** `get_alerts` and `get_weather_summary` now read the warnings of the Office National de la Météorologie, the national weather service, for heat, cold, rain, snow, wind, sand and thunderstorms. Before, the answer was that Algeria is not covered.
  - **What it shows.** Every warning in the service's list that has not ended, each with its province, in the service's own English text. They are not matched to your exact place, because the area that the service draws can leave out a town of the province. When there are more than an answer can show, it names the provinces of the rest, 40 at most, and counts the others.
  - **Never an all-clear.** The answer never has a ✅. We could not compare the list with the service's own warning map (https://ametvigilance.meteo.dz), so a warning can be missing, and every answer says so.

### Changed

- `check_service_status` names the Algerian weather service among the sources that it does not check.

## [1.142.0] - 2026-12-29

### Added

- **Official warnings for Malaysia, with no key.** `get_alerts` and the alerts section of `get_weather_summary` said that Malaysia was not covered. They now show the warnings of MET Malaysia: thunderstorms, continuous rain, strong winds and rough seas, and tropical cyclones.
  - **For the whole country.** MET Malaysia names the districts in the text only. The server does not compare them with your place, so every place gets every warning. Read the text to see where it applies.
  - **Never an all-clear.** The list can be incomplete, and earthquake, tsunami and river flood warnings are not in it. When it has no warning in force, or cannot be read, the answer says so and links to MET Malaysia's own site.

## [1.141.1] - 2026-12-29

### Fixed

- **`get_weather_summary`, countries with a national warning feed:** a warning could be lost when the summary asked for the alerts more than once. Its text was read on the first try and could not be read on a later one, while the feed still listed it. The answer then only counted it as "could not be loaded". It is now usually shown again, as any other warning, and is no longer in that count. This mostly happened with `CACHE_ENABLED=false`. There is no new "✅ No active weather alerts" and no further request, and `get_alerts` is unchanged.
  - **When it stays as before.** A warning is not brought back when it is over, when any of the tries read a cancellation or an update of it, or when a later list left it out or gave it another date or link. A warning that is still in force can stay in the count too: nothing is added when that would take away a warning that the answer already prints, for example when a cancellation or an update of it was read on the first try only.

## [1.141.0] - 2026-12-29

### Added

- **Measured daily values for past dates in Finland, with no key.** `get_historical_weather` gave model values only there. The answer now ends with the daily high, low and precipitation measured at a nearby station of the Finnish Meteorological Institute (FMI), Åland included. The model values above the section are unchanged.
  - **How far back.** To 1940 at Helsinki and Sodankylä, and to the early 1960s in most of the larger towns. Only stations that still work are used, so some towns, such as Tampere, Jyväskylä and Lahti, have a section for recent years only.
  - **Trace.** `trace` means less than 0.1 mm, as FMI marks it. It is not shown as a dry day. For days before 1 July 1958 a line says that this server could not check these marks.
  - **Precipitation.** Some places, such as Ivalo, have only high and low. For some years, for example 2010, this is so in many towns, such as Oulu and Vaasa. Stations that measure only rain are not used, because their mark for a dry day also stands on some wet days.

### Changed

- **`check_service_status`** names the station history of DWD, GeoSphere Austria, RMI, CHMI and FMI in its list of services that it does not check.

## [1.140.0] - 2026-12-29

### Added

- **Measured daily values for past dates in Belgium and Czechia, with no key.** `get_historical_weather` gave model values only there. The answer now ends with the daily high, low and precipitation measured at a nearby station of the Royal Meteorological Institute of Belgium (RMI) or the Czech Hydrometeorological Institute (CHMI), as it does in Germany and Austria. The model values above the section are unchanged.
  - **Belgium.** Values go back to 27 February 2000. The section says when a value is not validated yet. A blocked gauge can read 0 for days while it rains everywhere else: such days read `no value`, not zero.
  - **Czechia.** Values come one to two days late, so yesterday normally reads `no value`. A dagger (†) marks a value that CHMI estimated and did not measure. A range that needs more than eight of CHMI's files, such as nine months of this year, has no section.
  - **When there is none.** Some places have no station near enough, for example Liège and Charleroi. The section is then left out with no message.

### Changed

- **`check_service_status`** names the station history of DWD, GeoSphere Austria, RMI and CHMI in its list of services that it does not check.

## [1.139.1] - 2026-12-29

### Fixed

- **On the edge of two avalanche regions, the level in force could be missing.** `get_alerts` and the alerts section of `get_weather_summary` showed the higher level first, also when its bulletin was over or had not begun. In Austria and the Italian Alps, where one service can publish later than its neighbour, the level that was in force was then nowhere in the answer. Now the level in force goes first, and the higher one is named beside it with the end or the start of its validity, in the line at the top too.
- **A summary that asks twice keeps the avalanche level.** `get_weather_summary` asks again when a part of the warnings is missing. On the edge of two regions, a level from the first try could be lost when the second try failed for one service or got a damaged bulletin. The answer now keeps it. A new bulletin still replaces an old one.
- **A doubtful hour has no range.** When the Czech or the Swedish river service sends two different values for one time of the last hour, the line with the lowest and the highest value of that hour is left out. When a US tide station has two different water levels at its newest time, the answer says that the station published no recent reading, and shows neither.
- **The warmest and the coldest day have a year when it is needed.** For a range that has a date twice, such as 2025-01-01 to 2026-01-01, `warmest high 58°F (Jan 1)` did not say which of the two days it was. It now reads `(Jan 1, 2026)`. This is so for the measured values in the US, Sweden and Switzerland, as it already was in Germany and Austria.

## [1.139.0] - 2026-12-29

### Added

- **Measured rivers and lakes for places in Switzerland, with no key.** `get_river_conditions` gave only modelled flow there. Below that answer, which has not changed, it now shows the nearest gauge of the Federal Office for the Environment (FOEN) on each of the nearest three rivers and lakes within 25 km, or six with `detail: "full"`.
  - **What it shows.** The discharge of a river, or the level of a lake as a height above sea level, as a 10-minute mean with its age. A river station never shows a level, because at some of them it is not the level on FOEN's own pages. When the values of the last hour differ, a line gives the lowest and the highest, because a dam or a power station can change a river within minutes.
  - **What to know.** The values are raw, and in our tests they were about 1 to 2 hours old. FOEN's service is slow, so the first question about a place often has no section, and the same question a few seconds later has it.
- **Measured water levels for places in Latvia, with no key.** The same tool now shows the hourly water level of the nearest three stations of the Latvian Environment, Geology and Meteorology Centre (LVĢMC) within 25 km, or six with `detail: "full"`. Each level is counted from that station's own zero. LVĢMC names the station and not the river, and the answer says so.
- **In both countries** the section gives no flood level, so a reading is not a flood warning or an all-clear. It is left out with no message when no gauge is near or the service cannot be reached, so a missing section says nothing about the river. FOEN gets the numbers of the stations near the place, never the coordinates; LVĢMC gets neither.

## [1.138.0] - 2026-12-29

### Added

- **Measured daily values for past dates in Germany and Austria, with no key.** `get_historical_weather` gave model values only there. The answer now ends with the daily high, low and precipitation measured at a nearby station of the Deutscher Wetterdienst (DWD) or GeoSphere Austria, as it already does in Sweden and Switzerland. The model values above the section are unchanged.
  - **What it shows.** One row for each day for ranges up to 31 days, and the totals for any range, with the station's name, distance and elevation. The high and low come from one station, and precipitation from its own nearest one.
  - **Which stations.** Only one within 25 km of the place, within 200 m of its elevation, and with a value on at least 80 % of the days.
  - **Hours.** The days are not local calendar days. The section names the hours that they cover. German stations changed them at different times, Berlin-Tempelhof on 1 April 2001 for example, and a range across the change names both.
  - **`trace` and `no value`.** `trace` means that there was precipitation, but too little to measure. `no value` is a day with no usable value. Neither is shown as a dry day.
  - **Values that can still change.** The section says when a value has not passed the service's full check.
  - **When there is none.** With no suitable station, for example in some mountain villages, or when a service is slow or down, the section is left out with no message.

### Changed

- **`check_service_status`** names the station history of DWD and GeoSphere Austria in its list of services that it does not check.

## [1.137.0] - 2026-12-28

### Added

- **The avalanche danger level for the Italian Alps, with no key.** `get_alerts` and the alerts section of `get_weather_summary` had it for South Tyrol and Trentino. They now have it for Piedmont, Aosta Valley, Lombardy, Veneto and Friuli Venezia Giulia too, from AINEVA, the network of the Italian avalanche services. The section has the levels for the region of the place, with heights and times of day, the avalanche problems, and the service's own texts in English.
  - **In the evening there are two levels.** AINEVA's bulletins run from midnight to midnight, and the next one comes out at about 17:00. The answer then has today's level and, in one line, that of the next bulletin. When today's bulletin cannot be read, the answer says so.
  - **What to know.** In winter a level is published every day, so a place in these mountains has no "✅ No active weather alerts" then. The level is for a whole region, not for one slope.
- **One line for the rest of Italy.** For Rome or Milan, for example, the answer says that no avalanche service is read there. For the Apennines and Sicily it links to Meteomont. The ✅ stays as it was.

### Changed

- **A point just outside the outlines of the avalanche regions in Italy**, by 0.5 km at most, now gets the level of the region beside it, and a line says so. This is so in South Tyrol and Trentino too.
- **`check_service_status`** now names these sources "Avalanche bulletins of Austria and Italy (the Alps)".

### Fixed

- **Avalanche danger, a region with two bulletins in one file:** the levels can differ. The more cautious one is now shown, and a line gives the other. Before, the first one in the file was shown.
- **Avalanche danger, a region number that cannot be read or is new:** its bulletin can be a second one for your region, so the answer now says that the danger may be higher, and "no snow" no longer keeps the ✅. This is so for Austria too. No such number is in the files seen so far.
- **Avalanche danger, an error text of the service's text generator** is no longer shown as a description of the danger.

## [1.136.2] - 2026-12-28

### Fixed

- **Airport reports (`source: "metar"`):** a report that is dated more than five minutes later than your computer's clock no longer reads "just now". The answer says how far ahead the report is, that its age is unknown, and that the report's time or the clock is wrong. The station, its values and a heat or frostbite line stay. That heat line no longer says that the sun was down, because the time is not certain. The US station reports have had this since v1.135.1.
- **US station reports:** a report dated on a day that does not exist, such as 31 November, is no longer shown with a made-up time ("40 minutes ago" on 1 December). It now counts as a report with no readable time: the server looks for another report first, and if there is none it says that the age is unknown. In past weather its row is left out and counted. No such report has been seen from the National Weather Service; this is a precaution.

### Security

- **Lightning (`mqtt` 5.18.1):** fixes a flaw that could let someone between a SOCKS proxy and a lightning broker given by its IP address pass as that broker (GHSA-2xf5-7hjp-m672), and a smaller one with topic names (GHSA-vqph-33jr-fw49). The default broker is not reached that way.

### Changed

- `axios` 1.23.0 and `fast-xml-parser` 5.12.2.

## [1.136.1] - 2026-12-28

### Fixed

- **Measured readings in Germany, Slovenia, Czechia, the Netherlands and Norway:** when the temperature of the nearest station is more than 25 °C from the model's, which is most likely a broken sensor, the server now tries the second nearest suitable station. Before, the section was left out.

## [1.136.0] - 2026-12-28

### Added

- **A measured reading for places in Belgium, the Netherlands and Norway, with no key.** `get_current_conditions` gave model values only there. The default answer now ends with the latest reading of one nearby station of the Royal Meteorological Institute of Belgium (RMI), the Royal Netherlands Meteorological Institute (KNMI) or the Norwegian Meteorological Institute (MET Norway), Svalbard included, with the station's distance, elevation and age. The eleven places that had this already have the same answers as before.
  - **What it shows.** Temperature and humidity in all three. Belgium also has wind, gust and precipitation, where the station measures them. Norway has precipitation at the stations that report it for the time of the reading. The source of the Dutch and Norwegian values does not say what time its wind values cover, so there is no wind line for them.
  - **How old.** At most 60 minutes in Belgium and the Netherlands, and 90 in Norway, where many stations report once an hour. The answer states the age.
  - **Elevation.** The Dutch and Norwegian values come with no station elevation. The server takes the height of the ground at the station from Open-Meteo's terrain model, and the answer says so.
  - **What to know.** RMI has not validated its values yet, and the service behind the Dutch and Norwegian ones states no quality check; the answer says both. In a Norwegian town the nearest station can stand beside a road.
  - **When there is none.** With no suitable station, for example in Liège or on a high summit, or when a service is slow or down, the section is left out with no message. The same holds in the Netherlands and Norway when the temperature of the station is more than 25 °C from the model's, which is most likely a broken sensor: no other station is tried then.
- **`check_service_status` names the two new sources** in its list of services that it does not check.

## [1.135.2] - 2026-12-28

### Fixed

- **Weather summary, countries with one feed for each language** (Bahrain, Qatar, Tanzania, Cameroon, Egypt, and the Turks and Caicos Islands): when one language could be read only on the first try and another one only on the second, the summary now shows the warnings of both. Before, those of the first try were lost, mostly with the cache off. They now stand in a block of their own at the end, which says that they can have been withdrawn since. As before, such an answer has no ✅. `get_alerts` is unchanged.

## [1.135.1] - 2026-12-28

### Fixed

- **Current conditions in the US:** a station report that is dated more than five minutes later than your computer's clock no longer reads "just now". The answer says how far ahead the report is, that its age is unknown, and that the report's time or the clock is wrong. The station, its values and a heat or frostbite line stay. That heat line no longer says that the sun was down, because the time is not certain. The summary has the same text.
- **River gauges in Czechia:** one station file that hangs no longer costs the whole `## Measured River Gauges (Czechia)` section. After 2.5 seconds the server asks for another station in its place, and then shows the rivers whose files came. When no file comes, the section is still left out with no message.

## [1.135.0] - 2026-12-28

### Added

- **Measured river gauges in Czechia.** For a place in Czechia, `get_river_conditions` now has a section `## Measured River Gauges (Czechia)` below the modelled answer: water level and discharge from the stations of the Czech Hydrometeorological Institute (ČHMÚ). It needs no key and no parameter.
  - **What it shows.** One station on each of the nearest 3 rivers within 25 km (6 with `detail: "full"`), each value with its age. When the values of the last hour differ, their lowest and highest stand below the reading, because a single raw value can be badly wrong. Forecasts in the same source are never shown.
  - **What it does not say.** It gives no flood level, so a reading is not a flood warning or an all-clear. The section is left out with no message when the service cannot be reached or is slow, so a missing section says nothing about the river.
  - **What is as before.** The modelled answer above it, a forced `source`, and the answers for all other countries.

## [1.134.0] - 2026-12-28

### Added

- **Avalanche danger in Austria, South Tyrol and Trentino.** `get_alerts` and the alerts section of `get_weather_summary` now show the avalanche danger level of the point's own warning service: Tyrol, Carinthia, Salzburg, Styria, Upper Austria and Lower Austria, and South Tyrol and Trentino in Italy. All published levels are shown, the highest first, with their heights and times of day, and with the avalanche problems and the texts on the danger. No key is needed, and no service gets a coordinate.
  - **Fewer green checks in winter.** A published level takes the ✅ away, level 1 included, and so does a bulletin that could not be read or is not in force. Vienna, Linz and other places outside all avalanche regions keep it.
  - **Vorarlberg is not read**, because no licence was found for its bulletin. The answer says so, gives the link, and never has a ✅ there.
  - **The rest of Italy is as before.**

### Fixed

- **Weather summary, Switzerland:** when SLF's avalanche service does not answer, the summary now ends after about 10 seconds. It took about 40 seconds before, because it asked SLF once more. The answer still has the weather warnings and says that the avalanche bulletin could not be read. The price: a level that SLF sends only later is not shown, and the weather warnings are not read a second time for this reason alone.

## [1.133.1] - 2026-12-28

### Fixed

- **Weather summary, Norway:** a warning for your point is now kept in more cases when NVE's avalanche danger could be read only on a later try and that try could not read the warning. This is for a warning drawn over your point or within 5 km of it, or with no clear area. The summary then shows the warning and says that the avalanche danger could not be read. A warning elsewhere in Norway does not replace the avalanche danger.

## [1.133.0] - 2026-12-28

### Added

- **A measured reading for places in Slovenia, Czechia and Latvia, with no key.** `get_current_conditions` gave model values only there. The default answer now ends with the latest reading of one nearby station of the Slovenian Environment Agency (ARSO), the Czech Hydrometeorological Institute (CHMI) or the Latvian Environment, Geology and Meteorology Centre (LVĢMC): temperature, humidity, wind and precipitation, with the station's distance, elevation and age. The eight places that had this already have the same answers as before.
  - **Which station.** The nearest one within 25 km that is within 200 m of the elevation of your place. In the mountains and in parts of Latvia there is often none.
  - **How old.** A Slovenian reading is at most 60 minutes old. CHMI and LVĢMC publish once an hour, so a Czech or Latvian one can be up to 90 minutes old. The answer states the age.
  - **Wind and rain.** In Latvia the wind is the average of an hour, and the line says so. Some Slovenian stations, two of the three in Koper among them, report wind and rain for half an hour only; they are shown with temperature and humidity alone.
  - **When there is none.** The answer is as before, and that says nothing about the weather. `get_weather_summary` and `source: "metar"` do not have the section.
  - **What is sent.** The three services get no coordinate. ARSO and CHMI get the number of one or two stations near your place.
  - `check_service_status` names the three among the services that it does not check.

### Fixed

- **US current conditions read from a station's raw text: a second copy of the same report no longer counts as the older report that must be close to it.** Copies with other seconds in their time did.

## [1.132.1] - 2026-12-27

### Fixed

- **Current conditions in Hawaii and Puerto Rico: a reading where there was none.** NWS often publishes a station report there with no decoded temperature, dew point, wind speed or pressure. When no station within 25 km had any either, the answer had no reading. `get_current_conditions` and `get_weather_summary` now read the values from the raw text of the same station report, and one line says so and that NWS may not have checked them. Heat and frostbite lines are worked out from these values too. The same holds in Guam and the US Virgin Islands with `source: "noaa"`; without it, the answer there is still from a weather model.
  - **When the text is not used.** It is read in full or not at all, and an older report of the same station must be close to it. A report in which NWS decoded even one of these values is never read this way, because NWS may have left out the others on purpose.
  - **What is as before.** Every answer that has a decoded reading, also one from another station within 25 km.

## [1.132.0] - 2026-12-27

### Changed

- **Lightning: no SAFE from a feed that shows no sign of life.** After 30 minutes of watching, `get_lightning_activity` and the lightning section of `get_weather_summary` could read a plain `🟢 SAFE` although the live feed had sent nothing at all, or only messages that could not be used. A computer clock that was more than 30 minutes fast had the same effect. When no usable strike of the last 30 minutes has come in from any area the server watches, the answer now reads `⚪ UNKNOWN (NO RECENT DATA)`. It says why, says that it is not an all-clear, and points to official weather services. The cautions about missed or removed strikes stay beside it.
  - **The price.** In quiet places the answer will often read `⚪ UNKNOWN (NO RECENT DATA)` where it read SAFE, for days in winter, although nothing is wrong. The feed sends a message only when a strike is detected, so the server cannot tell a quiet sky from a silent feed.
  - **What ends it.** One recent strike in any watched area, also far away, brings SAFE back for every place whose time window was watched in full. With a part of it watched, the answer is `SAFE (LIMITED DATA)`, as before.
  - **What is as before.** ELEVATED, HIGH and EXTREME, the first 30 minutes of a new area, and the answer when the feed cannot be reached.

## [1.131.1] - 2026-12-27

### Fixed

- **US rivers:** one unreadable entry in a gauge's list of past crests no longer turns the whole river answer into an error.

## [1.131.0] - 2026-12-27

### Added

- **A measured reading for places in Sweden, Switzerland and Germany, with no key.** `get_current_conditions` gave model values only there. The default answer now ends with the latest reading of one nearby station of SMHI, MeteoSwiss or the Deutscher Wetterdienst (DWD): temperature, humidity, wind and precipitation, with the station's distance, elevation and age. Finland, Denmark, Greenland, the Faroe Islands and Austria had this already, and their answers do not change.
  - **Which station.** The nearest one within 25 km that is within 200 m of the elevation of your place. In the mountains there is often none, so a valley never gets the reading of a summit.
  - **How old.** A Swiss reading is at most 60 minutes old. SMHI publishes once an hour, about 40 minutes after the reading, so a Swedish one can be up to 90 minutes old. So can a German one, because DWD writes its files every half hour. The answer states the age.
  - **Very light rain or snow in Germany.** When DWD's sensor detected precipitation but the amount prints as 0, the line says so, for example `0.0 mm, but the station detected precipitation too light to measure`.
  - **When there is none.** The answer is as before, and that says nothing about the weather. `get_weather_summary` and `source: "metar"` do not have the section.
  - **What is sent.** SMHI, MeteoSwiss and DWD get no coordinate. DWD gets the number of one or two stations near your place.

## [1.130.0] - 2026-12-27

### Added

- **The avalanche danger level for places in Switzerland, with no key.** `get_alerts` and `get_weather_summary` showed only weather warnings there. They now also show what the Swiss avalanche service SLF says for the region of your place. For example: `**Avalanche danger (SLF), Davos:** 2 Moderate (2+) all day, valid until 2026-12-28 17:00 Swiss time.`
  - **What it says.** The level, or both levels when SLF gives two for one day, with the higher one first. Then the time for which the bulletin is valid, the avalanche problems with SLF's own sentence on slopes and heights, and its description of the danger.
  - **When there is no level.** The answer says why: SLF has none for this region, no bulletin is in force (as in most of the summer), the place is outside all regions, or SLF writes "no snow" or "no rating". None of these is an all-clear, and the answer says so.
  - **Fewer green checks in winter.** Any published level takes the ✅ away, level 1 too, because level 1 does not mean "no danger". So does a bulletin that could not be read. Nothing here adds a ✅.
  - **When SLF cannot be read,** one line says so, and the weather warnings stand as before. A summary asks SLF again, but never drops a weather warning to show the avalanche level.
  - **SLF does not learn your place.** The server loads one file for the whole country and finds the region on your computer. It keeps the file for up to 15 minutes, also with `CACHE_ENABLED=false`, because SLF asks for little load.

### Fixed

- **A warning that has ended does not come back in a summary.** In `get_weather_summary`, a warning that ends while the summary is being made is no longer shown as active because another warning document could not be read.
- **A summary no longer leaves out a warning that came through the feed of another language.** Some countries publish one warning feed for each language. When a feed failed during a summary, a warning in force could be left out if its document named another language than the feed it came with.

## [1.129.0] - 2026-12-27

### Added

- **Sweden: measured river flow, with no key.** For a place in Sweden, `get_river_conditions` now adds a section `## Measured River Flow (Sweden)` below the modelled answer, which does not change. It shows the nearest 3 stations of the Swedish Meteorological and Hydrological Institute (SMHI) within 25 km (6 with `detail: "full"`), each with its discharge, its age, and the lowest and highest value of the last hour when they differ.
  - **Which river.** SMHI names the station and the main basin, not the river. So the answer gives the size of the area that drains to the station: a small area means a small stream, not the main river.
  - **How to read it.** There is no flood level and no water level. A reading is not a flood warning or an all-clear. Dams and power stations can change a flow within minutes. A value can be wrong, for example when there is ice.
  - **Old or doubtful values.** A reading over 3 hours old is marked as old, and one over 6 hours old is not shown. When the newest value of a station cannot be used, the station is left out, and no older value takes its place.
  - **When it is missing.** Many places have no station within 25 km, for example Gothenburg, Umeå and Gävle. The section is also left out when SMHI cannot be reached or is slow. That says nothing about the river.
  - **What is sent.** SMHI gets no coordinate: the server reads one file for the whole country. For raw coordinates in or near Sweden, the server may look up the country with Nominatim, as it does for other places.

## [1.128.0] - 2026-12-27

### Added

- **Rain in the next two hours from radar, in Norway, Sweden, Finland and Denmark, with no key.** For most places there, such as Oslo, Stockholm and Helsinki, `get_forecast` with `granularity: "minutely"` could say only that no 15-minute model covers the place. It now gives the rate every 5 minutes for almost two hours, from MET Norway's radar nowcast. For example: `| 20:20 | 0.7 mm/h |`.
  - **What it can and cannot see.** The radar picture is moved forward in time. Rain or snow that forms later is not in it, and the answer says so. When no rain or snow is on its way, one line says that, and that it is no promise of dry weather.
  - **Where the radar does not reach,** as in Jutland and in some mountain areas of Norway, the weather model answers as before. Where no model covers the place either, the answer says so. A missing rate is never shown as dry.
  - **When the radar is out or cannot be read,** a line above the model's answer says that it is not from radar. With no model for the place, a failed request is an error.
  - **What changes for you.** In eastern Denmark and southern Sweden the radar takes the place of the weather model, so the hourly chance of precipitation is not shown there. `source: "openmeteo"` still gives the model.

## [1.127.0] - 2026-12-27

### Added

- **NEA's own two-hour forecast for places in Singapore, with no key.** `get_forecast` gave model values only, and `granularity: "minutely"` could say only that no 15-minute model covers Singapore. Below the forecast it now shows what Singapore's National Environment Agency (NEA) says for the area near your place, on daily, hourly and minutely forecasts. For example: `**11:30 PM to 1:30 AM, Singapore time:** Light Rain`.
  - **Which area.** NEA names 47 areas and gives one reference point for each, not its borders. The answer takes the area with the nearest reference point, within 6 km, and says how far away that point is. It does not say that your place is in that area.
  - **What it says.** NEA's word is shown as published, with the period and the issue time. It is shown only until its period ends.
  - **When there is none.** If the forecast is missing, late or cannot be read, the answer is as before. That says nothing about rain. It is not a warning service.
  - **Where it is not.** `get_weather_summary`, the seasonal view, `compare_models`, `ensemble_spread` and `source: "noaa"` do not have it.

## [1.126.0] - 2026-12-27

### Fixed

- **A summary keeps the warnings when another source hangs.** `get_weather_summary` asked its sources one after another within one time limit. When the forecast source accepted a request and never answered, too little time was left for the sections after it, and official warnings could read "unavailable" although their source was working. This hit places with a slow warning list, such as Germany. The sections now run at the same time. If the warnings, or a part of them, cannot be read at first, they are asked again later in the same call, so many short outages no longer hide them. This costs time when a warning source has a fault: a source that stops answering for only a second or more can make the summary take about 30 seconds, and one that never answers up to 55 seconds. In rare cases a warning is still not read, for example when its source is down at each try. The answer then says that warnings are missing or unavailable. A normal answer has the same text and comes slightly sooner.
- **A summary for a US place gives a forecast when NOAA does not answer.** When the National Weather Service accepted the forecast request and never answered, the forecast section read "unavailable". It now shows the MET Norway forecast, with a line that says so. `get_forecast` is unchanged.

## [1.125.0] - 2026-12-27

### Added

- **What NOAA expects of the drought at a place in the US, with no key.** With `include_fire_weather`, `get_current_conditions` said how much of the county is in drought, and not what comes next. Below that line it now adds what the two drought outlook maps of NOAA's Climate Prediction Center say at the point, for one month and for about three months, each with its own issue date. For example: `Forecast for December 2026: drought unchanged (issued 2026-11-30). Forecast through 2027-03-31: drought improves (issued 2026-12-17).` The words are those of NOAA's map: "improves" means that some drought remains, "removed" that NOAA expects it to end. The line appears on every source, for the 50 states and Puerto Rico, when at least one of the maps has a drought word at the point. A map that has a gap there, cannot be read, is slow or is too old is "not available here", never "No drought". The line is left out without a message after a failure or after 6 seconds, so no line says nothing about drought. The description of `include_fire_weather` now names the drought lines, so that an assistant can find them. `get_weather_summary` does not change.

### Fixed

- **US rivers: a past crest no longer shows a height of -1 ft or a flow of -1 cfs.** NOAA writes these numbers where nothing was recorded. A crest with no height on record now shows its flow alone (`2025: 9100 cfs`, before `2025: -1.00 ft (9100 cfs)`), and one with no flow shows its height alone. Seen at eight gauges in western Washington. No crest is left out.
- **US rivers: flood stages have the decimals that NOAA publishes.** The major flood stage of the Jordan River at 90th South in Utah is 7.45 ft and was printed as 7.5 ft. The flood marks were already compared with NOAA's own number.
- **Alerts: two clearer texts in `get_alerts` and `get_weather_summary`.** The group of warnings drawn beside your point has a shorter heading, `Drawn beside your point`; the line above it and the note on each warning still say that it is within 5 km and not over it. A US alert that comes with no type has the title `Weather alert (type not given)`, where it had four asterisks. The same warnings are listed as before.

## [1.124.0] - 2026-12-27

### Added

- **A measured reading from a nearby weather station in Finland, Denmark, Greenland, the Faroe Islands and Austria, with no key.** For a place there, `get_current_conditions` gave values from a weather model, or one airport's report if you asked for it. Below the model values it now adds what a real station measured: the temperature, and the humidity, wind and precipitation when the station has them. For example, `- **Station:** KALS, 15.2 km (9.4 mi) away, elevation 1,352 m (4,436 ft)` and `- **Temperature:** -0.8°C (30.6°F)`. The stations belong to the Finnish Meteorological Institute, the Danish Meteorological Institute and GeoSphere Austria.
  - **Which station.** The nearest one within 25 km whose height is within 200 m of your place, so a village in the Alps does not get the weather of a summit. The answer names the station, its distance and height, and the age of the reading, which is never over 60 minutes.
  - **Broken sensors.** The Danish and Austrian values are raw and not checked. A station more than 25 °C away from the model's temperature is not used, because that is most likely a fault.
  - **When there is none.** If no station fits, or the data does not come in time, the answer is as before. That says nothing about the weather. The Austrian service is sometimes slow; ask again after half a minute.
  - **Where it is not.** `get_weather_summary` and airport reports (`source="metar"`) do not have it. The data is published under CC BY 4.0.
- **A setup guide for Home Assistant, n8n and LangChain.** `docs/INTEGRATIONS.md` says for each one what you need, which setting to copy and what does not work.

## [1.123.0] - 2026-12-27

### Added

- **France: measured river levels and flow.** For a place in France, `get_river_conditions` now adds a section `## Measured River Gauges (France)` below the modelled answer, which does not change. It shows the nearest station with a recent reading on each of the nearest 3 rivers within 25 km (6 with `detail: "full"`): the water level and the discharge, each with its age. At Paris it shows the Seine at Austerlitz. Guadeloupe, Martinique, French Guiana, Réunion and Mayotte are included, where a station has a reading from the last 6 hours. The data come from Hub'Eau, the French public water data service, under the Licence Ouverte.
- **How to read the French levels.** Each level is counted from the station's own zero, which at some stations is sea level, so it is not a water depth. There is no flood level, and a reading is not a flood warning or an all-clear. A reading over 3 hours old is marked as old, and one over 6 hours old is not shown. A reading that the publisher marks as doubtful, estimated or out of the sensor's range is not shown either, and no older one takes its place. The line says so when the station has another value to show; a station with nothing to show is left out without a word. Only the 40 nearest stations are read, so a small river can be missing near Paris.
- **England: measured rain in the last day.** When the dates you ask for include today or yesterday, `get_historical_weather` now ends with a section `## Measured rain nearby (Environment Agency, England)`. It gives the rain of the 24 hours up to the newest reading of one gauge within 10 km, with its distance and how many of the 96 quarter-hours were read. This is not the total for the dates you asked for, and the section says so. A missing quarter-hour is never counted as dry; the total then says `at least`. The figures above it come from a model and do not change.
- **England: the highest level on record at a river gauge.** In `get_river_conditions`, a gauge whose level is compared with its typical range now also shows the highest level that the Environment Agency has on record there, with its date and the year the gauge opened. The River Ouse in York reads `5.40 m on 4 November 2000 (gauge opened in 1996)`. It is a past high and not a flood level: flooding can start well below it. The line also says when the level now is at or above the record, and when the Agency has a higher level of the last year that the record does not have yet. It is left out when the Agency's own numbers contradict it, and only the nearest 5 gauges can have it.
- **When the French rivers or the English rain are missing from an answer.** The section is left out when no station near you can be used, or when the service cannot be reached or is slow. That says nothing about the river, and it does not mean that it was dry. In a slow hour the first call at a place can take 6 seconds and have no section, and a later one has it.
- **What is sent.** No key is needed. Hub'Eau gets your coordinates, rounded to 2 decimal places, and only when the place is known to be in France. For the rain, the Environment Agency gets no coordinate, only the number of a gauge. For raw coordinates in or near France or England, the server may look up the country first.

## [1.122.0] - 2026-12-27

### Added

- **US forecasts say from what height it snows.** In the daily `get_forecast` for a US place, a period with rain or snow now also has the snow level of the National Weather Service, for example `Snow Level: 4,800 to 5,700 ft above sea level (this point: 6,227 ft)`. That is the lowest height at which the precipitation is expected to be snow, and the height of your point is beside it. A range shows how the level changes while it is wet. The line is left out when the snow level is more than 1,000 m (3,281 ft) above your point, and where the National Weather Service does not publish it. So a period without the line can still have snow, and the answer says so. Hourly forecasts and `get_weather_summary` do not have it.
- **Mountain snowpack: the median date on which the snow is gone.** Near a snow measuring site in the western US or Alaska, the snowpack section of `get_current_conditions` now gives the median date on which the snow at that site is gone, for example `Median date the snow is gone: around Jun 3.` In about half of the years it is later.

### Fixed

- **A US forecast no longer starts with hours that are over.** The server keeps a US forecast for up to 2 hours. When you asked again in that time, the hourly list could start one or two hours too early, and in the evening the daily list could still start with `Today`. If you asked for one day, you got the day that was over and not tomorrow. The list now starts with the hour or period that is still running, in `get_forecast` and in `get_weather_summary`. The values themselves were right.

## [1.121.0] - 2026-12-27

### Changed

- **A warning drawn just beside your point is now listed, in eight countries.** In Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia and New Zealand, warnings are matched by the area that the weather service draws. These areas are rough: a severe thunderstorm warning that names Wellington City left out its centre by about 2 km, and the answer there was a ✅. A warning drawn within 5 km of your point now has a block of its own, marked as beside your point and not over it, and there is no ✅. It takes no place from the warnings over your point. This is for `get_alerts` and the alerts section of `get_weather_summary`.

### Fixed

- **A warning no longer disappears early when the weather service sends the next one ahead of time.** Some services, seen in Tanzania, Bahrain, Madagascar, Libya and Thailand, send the warning for the next period as an update of the present one, hours before that one ends. Both are now listed until the first one ends. An update for the same or an overlapping period still replaces the old warning at once, and a cancellation still ends it.
- **Damaged entries in the alert lists are counted, and never read as an all-clear.** These are precautions: no such entry was ever seen from these services.
  - **United States:** one damaged entry no longer hides the other alerts of the National Weather Service. A line gives the number of entries that could not be read, there is no ✅, and the next call asks again. A missing time, severity, urgency or certainty reads `not given`, and a time that cannot be read says so. A missing time was printed as a date in 1969 before.
  - **Europe:** an entry of MeteoAlarm with no content counts as not read and takes the ✅ away. A damaged language mark no longer makes the whole country fail.
  - **The eight countries above, and India where its areas are read:** a warning with a part of its area that cannot be read, or drawn as a circle, no longer counts as elsewhere. It is listed for the whole country, a line says that its area could not be read, and there is no ✅ while it is in force. A point inside a part that can be read is still matched. At Tierra del Fuego such a warning keeps the text that names the place.
  - **Norway:** a landslide or flood warning that NVE lists twice keeps its title when only the second copy has one. Without the title, `get_alerts` could fail when MeteoAlarm's list was down too.

## [1.120.0] - 2026-12-26

### Added

- **Europe: how much of the PM10 is wildfire smoke.** When the European air quality model (CAMS) finds smoke from wildfires in the PM10 at your point, `get_air_quality` now has a line for it directly below the PM10 line, for example `Wildfire smoke in this PM10: 81 μg/m³` of 96. The air quality section of `get_weather_summary` has it too. It is a model value for this hour and not a measurement. No line does not mean that there is no smoke. There is no new request and no key, and nothing changes outside the area of that model, which also covers Turkey and the north of Africa.

### Changed

- **A shorter README.** The npm page cut off the end of the old one. The long parts are now pages of their own: features, coverage, data sources and configuration, all in `docs/`.

## [1.119.1] - 2026-12-26

### Fixed

- **US river gauges that publish the flow first: stage and flow are no longer mixed up.** At about 1 % of the US gauges (122 of 13,049), NOAA sends the flow before the stage. `get_river_conditions` showed the flow of these gauges as a stage in feet, and the stage as a flow. The Green River near Auburn read `1.30 ft` and `58.60 kcfs`, and is at 58.6 ft with 1,300 cfs. Each number is now named by the unit that NOAA sends with it. A number whose unit cannot be read is shown without a name.
- **False and missing flood marks at these gauges.** A flow was compared with flood levels in feet. The forecast for the Kennebec River at Skowhegan was marked `MINOR`, although the flow was a quarter of the one where minor flooding starts. At other gauges a forecast above a flood level had no mark. A stage is now compared with stages and a flow with flows. Some marks go away because of this. NOAA's own flood category stays in the answer as before. When a forecast, or a part of it, cannot be compared with NOAA's levels, or its unit cannot be read, a line says so, and that this is not an all-clear.
- **Flood levels that NOAA publishes as a flow are shown.** For such gauges the answer said that NOAA publishes no thresholds. The action, minor, moderate and major levels now have their flow, for example `**Action Stage:** 6000 cfs`, also at other gauges where NOAA publishes no level in feet. There the answer says that the stage is not compared with them, and that this is not an absence of flood risk.
- **US river forecasts no longer list times that have passed.** The forecast series with `detail: "full"` could start with hours that were over. These points are now counted in one line, which also names the highest flood level among them. A single forecast whose time has passed says so. Its flood category stays, with the words "for a time that has passed", and a passed "no flooding" no longer has a ✅.
- **An old US gauge reading says how old it is.** A reading over 6 hours old now has its age and the words "This reading is old and does not show the river now". Its flood category stays, with the words "at the time of the reading; the state now is not known", and an old "no flooding" no longer has a ✅. One gauge showed a reading of 22 days ago under "Current Conditions".
- **A US gauge reading or forecast whose time cannot be read is no longer shown as dated.** A date such as 30 February was printed as another day. The answer now says that the time cannot be read and leaves the values out. NOAA's flood category stays, with the words "it is not known for what time" and never with a ✅. Such points of a forecast series are counted, with the highest flood level among them. No such time was ever seen.
- **A damaged series from one US gauge no longer costs the whole gauge list.** When NOAA sends something that is not a list of readings, `get_river_conditions` could answer with an error for every gauge. The other gauges are now shown, and a line at the damaged one says what could not be read, and that this is not an all-clear. No such answer was ever seen.

## [1.119.0] - 2026-12-26

### Changed

- **Norway: flood warnings when MeteoAlarm's list cannot be read.** NVE's flood warnings normally come with MeteoAlarm's list. When that list fails, `get_alerts` and the alerts section of `get_weather_summary` now read them from NVE itself, for a point on the mainland, and show them in a section of their own. Before this, such an answer had no flood warnings and said so.
- **Norway: an answer where the call failed before.** When MeteoAlarm's list cannot be read and NVE has a flood or landslide warning anywhere in Norway, you now get that warning and not only an error, also when MET Norway's own list has no warning or cannot be read. The first line says what is missing. There is never a ✅ in these answers. When no list has a warning, the call fails with the same message as before. The answer or the error can take up to 10 seconds longer. NVE gets dates and the numbers of its own warnings, never your coordinates.

### Fixed

- **Norway: a landslide warning with one of its two languages missing no longer counts as ended too early.** The missing text can have a later end, so the warning stays in the list and says that the other end is not clear. No such warning was ever seen.
- **Norway: a cancelled or test message of NVE that has no text is named as such.** It was listed as a landslide warning that could not be read. It is still named, and there is still no ✅. No such message was ever seen.
- **Norway: an empty MeteoAlarm list that was not read whole now says so.** When MeteoAlarm's list had no warning but one of its entries could not be read, or when only its short list was there, `get_alerts` and `get_weather_summary` still said that all warnings in the list are included. They now say that the list was not read whole and that a warning can be missing. When an entry could not be read, the headline now also says that it speaks of MeteoAlarm's list alone, and whether MET Norway's own list has a warning. No ✅ is added or removed.
- **A warning level or a warning area that is published in two pieces is read as it was written.** Some XML can hold a value in pieces (CDATA). The spaces between the pieces were lost, so a level that is no colour could read as green, which means no warning, and an outline that was never closed could look complete. In both cases a warning could be missing from `get_alerts` and `get_weather_summary`. An area that only the new reading shows is used to match your point, never to say that the warning is elsewhere. No publisher is known to do this, and none of 10,746 recorded warnings reads differently.

## [1.118.0] - 2026-12-26

### Fixed

- **A sunset after midnight now says that it is on the next day.** In places such as Reykjavik in June, the sun sets a few minutes after midnight. The daily `get_forecast` from Open-Meteo showed `Sunset: 12:02 AM`, which read as a sunset before the sunrise. It now shows `Sunset: 12:02 AM (next day)`. The same holds in `get_weather_summary`.
- **Norway and Svalbard: a fitting last line when NVE lists no avalanche problem.** On a day with a low level NVE can list no avalanche problem. The avalanche section of `get_alerts` then ended with "heights and slope directions are missing", although there was no problem that they could belong to. It now says that no avalanche problem is listed, and that this does not mean that there is no danger. The levels do not change, and no ✅ is added or removed.
- **England: levels marked as tidal are shown.** `get_river_conditions` left out about a hundred stations that report a level, because the Environment Agency gives no river name for them and marks the level as tidal. At Leith the answer said that no river gauge was found, while two stations there reported a level. These levels are now in the section for stations with no river name, up to 5 of them (25 with `detail: "full"`), with the words "Level marked as tidal". They are never counted as river gauges, and an answer with no river gauge still says that it is not an all-clear. Records that are only the difference between two gauges, at the Thames Barrier, are not shown as levels.
- **England: gauges classed as coastal say so.** A river gauge that the Agency classes as coastal, such as the River Ouse at Goole, now says that its level may rise and fall with the tide. Its level is no longer compared with a typical range. Seven gauges near the Humber that had such a comparison no longer show a range. This is known for the nearest 5 gauges of an answer.
- **England: lakes and reservoirs are named as such.** Windermere, Ullswater, Derwentwater and five other names in the list of river gauges now have a line that says that the water is a lake or reservoir and not a river. They keep their typical range and stay in the count.

## [1.117.0] - 2026-12-26

### Added

- **Norway: official landslide warnings.** `get_alerts` and the alerts section of `get_weather_summary` now have a section with the landslide warnings of NVE, the Norwegian directorate that issues them, for debris avalanches, debris flows and slushflows on the mainland. MeteoAlarm's list had none of these warnings in an earlier check, so before this a place under an orange landslide warning could have an answer with a ✅ and no word about it. Warnings drawn over your point or within 5 km of it are shown with their text, and a line above the result counts them. Those elsewhere in Norway have a line each. A warning that could not be read is named, because it may apply to your point. NVE lists warnings from yellow level up, for today and the next two days, and a landslide can also happen without one: the answer says so. NVE gets dates and the numbers of its own warnings, never your coordinates. No key is needed.

### Changed

- **Norway: fewer green checks.** With no weather warning in force there is no longer a ✅ when NVE has a landslide warning in force or announced anywhere on the mainland, or when its list could not be read whole. The answer says which of the two it is.
- **Norway, when MeteoAlarm's list cannot be read:** the first line now says that the weather warnings below come from MET Norway's own list, because NVE's landslide warnings are in the answer too.

### Fixed

- **Greece: `&` in place of `&amp;` in warnings.** Greece publishes the name of one area with an escape too many, so `get_alerts` and `get_weather_summary` showed "East Sterea `&amp;` Evvoia" in the area and the headline. They now show "East Sterea `&` Evvoia". The same holds for every country whose warnings come from MeteoAlarm. The number of warnings, their order and all other texts do not change.

## [1.116.0] - 2026-12-26

### Changed

- **Norway and Svalbard: where each avalanche problem is.** In the avalanche section of `get_alerts`, each avalanche problem now says which slopes it is on and at which heights, for example "Slopes facing: N, NE, E, SE, NW. Heights: above 400 m (about 1,300 ft)." You see it at `detail` `standard` and `full`, and in `get_weather_summary` at those levels. The heights are NVE's, in metres. A server that is set to miles adds feet, rounded so that the zone is never smaller. "Not given here" means that NVE's value is missing or not clear. Other slopes can be dangerous too, and the answer says so. `detail: "summary"` is as before.
- **Norway: a warning drawn within 5 km of your point counts as one for your point.** The areas of the warnings are rough, and a town can lie just outside: Kristiansand is 0.2 km outside a gale warning of 25 December 2026, and it was listed under "Elsewhere in Norway". `get_alerts` and `get_weather_summary` now list such a warning with those for your point and say that it is drawn beside it, as they do in Sweden, Switzerland, the United Kingdom, Estonia and Latvia. The same holds for a warning that only MET Norway's own list has: it was a number in the last line and is now shown in full. When some warnings could not be read, the note at the top no longer says that all are included. No ✅ is added. One can go: at sea at the edge of the area, when a warning is drawn beside your point.
- **Six countries: other warnings no longer take the place of those over your point.** `get_alerts` shows at most 10 warnings for your point, or 25 with `detail: "full"`, and counts the rest. Each kind now has that limit for itself: drawn over your point, drawn within 5 km of it, and with no usable area. Before, many of the last two could push a warning drawn over your point out of the list and into the count. This holds in Norway and also in Sweden, Switzerland, the United Kingdom, Estonia and Latvia. An answer can only get longer, and only when there are more warnings for your point than the limit.

### Fixed

- **England: stations on the tide or the coast are no longer called river gauges.** The Environment Agency lists 71 of its stations under `Tide`, a sea or a coast in place of a river. `get_river_conditions` counted them as river gauges, so at Dover the first "river gauge" was the sea, and at Portsmouth three of the five gauges shown were. They are now in the section for level stations with no river name, each with its level and the name it is listed under, and the river gauges take their places in the list. One with no current level is named in a note. Where no river gauge is near, the answer now says so, and says that this is not an all-clear.
- **England: a river level that moves with the tide says so.** River gauges that measure the tide, such as the River Tweed at Berwick and the Thames in London, showed a level with no word about it. One line now says that it can rise and fall with the tide and does not show by itself whether the river is high. A level at such a gauge is never compared with a typical range.
- **Canada: "Tomorrow" in the air quality health index is no longer a day off after midnight.** ECCC's day names count from the time of issue, so from local midnight to about 6 AM its "Tomorrow" is today. The dates beside the names were always right. The line with the time of issue now says so too, for example "the day names count from Fri Dec 25, and today is Sat Dec 26". The names, dates and values do not change.
- **No more "outside NOAA's coverage area" at sea and on the Great Lakes.** With `source: "noaa"`, `get_forecast` and the forecast section of `get_weather_summary` gave this text for points that the US National Weather Service knows but has no forecast for. The error now says that, and names the source that has model data. With `source: "auto"` nothing changes: Open-Meteo answers, as before.
- **Marine: two slow sources hold up the answer for less time.** Near Australia, `get_marine_conditions` now waits at most 20 seconds for the wave buoy reading, not 30, and then says that it could not be retrieved. Everywhere, it waits at most 12 seconds, not 30, for the modelled tide and sea temperature, and then leaves them out. In both cases the request goes on, so a call shortly after can have them. Answers that come in time are unchanged.
- **Norway: a warning that draws more in its other language is no longer listed as elsewhere.** Only the areas of the shown text were compared with your point. Such a warning now stands with those for your point, with the note that it may apply there. None was seen in recorded data.

## [1.115.0] - 2026-12-26

### Added

- **Norway and Svalbard: avalanche danger.** `get_alerts` and the alerts section of `get_weather_summary` now have a section with the danger level that NVE, the Norwegian avalanche warning service, publishes for the region around your point: today, tomorrow and, when it is out, the day after. A line above the result has the levels, for example "today 3 Considerable, tomorrow 3 Considerable". The section has NVE's main message, avalanche problems and advice, and `detail: "full"` adds its mountain weather and the assessment in Norwegian. NVE rates 24 regions daily in winter. For the other 22 it publishes a warning only at level 4 or 5, and the answer says so. A missing rating, a point outside all regions and a forecast that cannot be read each have their own text, and none of them reads as "no danger". The level is for a whole region, not for one slope, and heights and slope directions are not shown, so the answer always links to the whole bulletin. NVE gets the number of the region, never your coordinates. No key is needed.

### Changed

- **Norway: fewer green checks in winter.** With no weather warning in force there is no longer a ✅ when NVE has published an avalanche level for the region on any of the three days, also when it is level 1, or when its forecast could not be read. The answer still says that no weather alert is active and points to the avalanche section. No warning is left out and no ✅ is added. An answer can take up to 10 seconds longer when NVE is slow.

## [1.114.0] - 2026-12-26

### Added

- **United States: a forecast of smoke near the ground.** When NOAA's model expects smoke from fires at your point, `get_air_quality` now shows it in a section of its own: the amount now, and the highest amount and its hour for up to three days. It works in the contiguous US, Alaska and Hawaii, with no key and no setting. The amounts are a model forecast and can be wrong by a factor of two or more. The section appears from 5 μg/m³, which is this project's own limit. When there is no section, that does not mean clean air: the amount can be low, the model can miss a fire, or the source may not have answered. An air quality answer for a US place can take one to two seconds longer. `get_weather_summary` does not show the section.

## [1.113.0] - 2026-12-26

### Added

- **Sweden, Switzerland, the United Kingdom, Estonia and Latvia: the warnings for your point come first.** `get_alerts` and the alerts section of `get_weather_summary` now compare the areas that these warnings draw with your point, as they do in Norway. In Switzerland one storm can be dozens of warnings, one for each small region, and those for your valley could be missing from the ten that were shown. The drawn areas are rough, so a warning drawn within 5 km of your point stands with those for your point and says so. No warning is left out: one whose area is missing or cannot be read whole is also listed with those for your point, and says that it may apply. An answer can be longer than before, because the warnings for your point and those elsewhere each have their own display limit. No all-clear is added: when nothing is drawn over your point or near it, the answer says that this is not an all-clear.
- **Official warnings for the Dominican Republic, with no key.** `get_alerts` and `get_weather_summary` show INDOMET's warnings, in Spanish as issued, for the whole country. There is never a ✅: the list holds only the 50 newest messages, almost all about floods and heavy rain, and the answer says so. With the optional Google Weather key, Google's list is shown below it. When there are more warnings than an answer can show, it names the areas of the rest.

## [1.112.0] - 2026-12-26

### Changed

- **One line for each label.** Answers with several labelled lines, such as a forecast day or a river gauge, now show one line each in clients that render Markdown. The words and numbers are the same, and the published text of a warning is not changed. In a marine forecast the `•` of each line is now `-`.
- **Norway: official warnings also when the European list cannot be read.** When MeteoAlarm failed, `get_alerts` for mainland Norway gave an error only. Now the answer shows MET Norway's own warnings when that list has any in force on or near the mainland. It begins by saying that the European list is missing, and with it NVE's flood warnings, and that this is not an all-clear. It is then no error result, and it never has a ✅. When MET Norway's list has nothing there, or cannot be read within 10 seconds, the error stays as it was. `get_weather_summary` has the same section.

### Fixed

- **European warnings whose title names no hazard now name it.** In Greece many warnings were headed only "Yellow Warning" or "Orange Warning", and at the standard level of detail the hazard was not told at all. Romania sends a code ("awareness_type=6, awareness_level=2") and Luxembourg "no text". The heading now has the hazard that MeteoAlarm publishes with the same warning, for example "Thunderstorm warning". Every other title stays as published, and no warning is added or left out.
- **A US forecast from another source says that NWS ice amounts are missing.** When the forecast of the National Weather Service fails or is slow, Open-Meteo or MET Norway answers in its place. Neither gives ice amounts, and the answer did not say so, so in an ice storm it looked complete. One line under the forecast now says that they are missing, and that this does not mean that no ice is expected. It names ice alone on a daily Open-Meteo forecast, and snow and ice on an hourly one and on a MET Norway forecast. The line does not mean that ice is forecast: it stands there in summer too. `get_weather_summary` has it as well.
- **A life-threatening warning above an error names the place that was used.** When `get_forecast` or `get_current_conditions` fails while such a warning is in force, the warning stands above the error. With a place name in the request, the **Location:** line now follows the warning, so you can see whether the name was matched to the right place.
- **A place with no readable name shows its coordinates.** When a geocoder or a saved entry gives a position and no name, the answer had no **Location:** line at all. It now shows the coordinates and says that the place has no readable name, in every tool that takes a name.

## [1.111.0] - 2026-12-25

### Added

- **Norway: the warnings for your point come first.** `get_alerts` and the alerts section of `get_weather_summary` now compare the areas that the Norwegian warnings draw with your point. Those drawn over it come first, then every other warning in Norway. No warning is left out: one whose area is missing or cannot be read stands with those for your point and says so. When no warning is drawn over your point, the answer says that this is not an all-clear, because the areas are rough.
- **Norway: MET Norway's own warning list is read as well.** The European list can lack a warning. On 21 February 2025 its short version lacked three ice warnings on land, one of them for Oslo. A warning that only MET Norway has is now shown in full when it is drawn over your point. The others are counted in one line with a link. No coordinate is sent, and no key is needed. If MET Norway's list does not arrive within 10 seconds, the European answer stands and says that a warning may be missing.

### Changed

- **Norway: longer answers, and fewer green checks.** The warnings for your point and those elsewhere each have the full display limit, so an answer can hold up to twice as many warnings. The ✅ now needs both lists: there is none when MET Norway's list has a warning for the mainland or its coast, or could not be read, was cut or is old. Other countries are not affected.

### Fixed

- **Svalbard and Jan Mayen: a warning with a damaged outline is always listed.** An outline that encloses no area could make a warning disappear when it lay away from the place. It is now listed as one that may apply to you.
- **Svalbard and Jan Mayen: an old warning list is named as old.** MET Norway normally renews its list within minutes. When the list was made more than 3 hours ago, or does not say when it was made, the answer now says that newer warnings may be missing. The warnings in it are shown as before.
- **The optional Google Weather key no longer gives a ✅ in the Dominican Republic.** Google answers there that it has no alerts, but its own coverage page lists no weather alerts for the country. An empty list now says that it is not an all-clear, and names the national weather service, INDOMET. Alerts that Google does have are shown as before.

## [1.110.0] - 2026-12-25

### Added

- **An answer for a place name says which other well-known towns have that name.** `city_name: "Río Grande"` is looked up as a place in Texas, so a person in Río Grande in Argentina could read a US "no warnings" as their own. Now a line under **Location:** says that the answer is only for the place above and names up to three towns of the same name in other countries, the largest first, for example "Rio Grande, Tierra del Fuego, Argentina". Add the country to the name to get one of them. The line is in every tool that takes a `city_name`, also for a place name in `WEATHER_DEFAULT_LOCATION`, and `save_location` has it too. The place that is used does not change. Names with a comma or a digit, saved names and coordinates read as before. Towns of the same name in one country (Portland, Springfield) are not named, and no line does not prove that a name is unique.

### Changed

- **A bare place name now also goes to Open-Meteo's geocoder**, to find those other towns. Until now it went there only when the other geocoders failed or found nothing. It is one request of at most 1.5 seconds; if it fails, the answer comes without the line. `SECURITY.md` says what is sent where.

### Fixed

- **Severe weather chances: every wind chance now has its own line.** With `include_severe_weather`, `get_forecast` showed only the strongest wind with a chance above 0, so a 1% chance of hurricane-force winds could hide an 85% chance of tropical storm winds. Now each chance above 0 is shown, strongest wind first. A low chance of gusts of 30+ mph, which was left out before, is shown too. If you use another wind unit, each limit is also given in that unit, for example `60+ mph, 97+ km/h`. NWS sent no wind chances in any forecast we looked at, so you have probably not met this fault: the change is for the day when it does.
- **US drought line: the milder categories are named too.** The line in the fire weather section of `get_current_conditions` named only the worst category, so a small area of severe drought could hide moderate drought in the rest of the county. It now names each category with at least 1% of the area, for example `22% of the county in D2 Severe Drought, 78% in D1 Moderate Drought, 100% at least abnormally dry (D0)`.

## [1.109.0] - 2026-12-25

### Added

- **Official warnings for Svalbard and Jan Mayen.** `get_alerts` and the alerts section of `get_weather_summary` now read MET Norway's own list there, also for the sea around them. Until now the answer was that nothing had been checked. A warning whose area covers your point is shown in full. The others around the place are listed in one line each, so in Longyearbyen you see a gale warning for the sea just outside. A warning whose area cannot be read is listed as one that may apply to you, and cancelled, downgraded or test messages are named apart. There is never a ✅: the only land warnings we have seen for Svalbard were for the area around Longyearbyen, and none for Jan Mayen. If the list cannot be read, the answer is an error that says where to look. Avalanche warnings are not in this list. No key is needed.

### Changed

- **Malta no longer gets a ✅.** MeteoAlarm's list for Malta was empty every time we looked at it, also in the older copies we could read, so an empty list does not show that there is no warning. The answer now says that this is not an all-clear, and why. A warning in the list is shown as before.
- **With a `GOOGLE_WEATHER_API_KEY`, Svalbard and Jan Mayen are no longer asked of Google.** MET Norway's own list is used instead, as in every other place where the server reads the national service itself.

### Fixed

- **The lightning connection now closes in time when the server stops.** A broker that did not answer could hold the shutdown until its limit.
- **The Golan Heights: the reason is always given.** When an entry of the list could not be read, or when MeteoAlarm's short list was used, the answer had no ✅ but did not say that the list may leave this place out. Now it does.

## [1.108.1] - 2026-12-25

### Fixed

- **European warnings: how many red and orange ones are left out.** A long list shows only the first 10 or 25 warnings, and the line below it gave only the number and the severity of the others. It now also counts the red and orange ones, for example `…and 53 more warnings (2 red, 17 orange), mostly Minor.` When none is left out, the line is the same as before.
- **A slow source no longer holds an answer for up to a minute.** Storm reports in `get_historical_weather`, the NOAA tides, water levels, water temperature and buoys in `get_marine_conditions`, and `include_solar` in `get_forecast` now wait 12 seconds at most. After that the answer says which part could not be retrieved, as it does for any failure, and shows the rest. A late reply is kept for your next question. Near Australia, the wave buoy can still take up to 30 seconds. The server also no longer opens a lightning connection after it was told to stop.

## [1.108.0] - 2026-12-25

### Added

- **Official warnings for Cameroon and Egypt.** `get_alerts` and `get_weather_summary` now read the warnings of Cameroon's National Meteorology Department (French and English) and of the Egyptian Meteorological Authority (English and Arabic). Both languages are read, because a warning is sometimes sent in one of them only. All warnings in force are listed for the whole country, with their text as issued. Neither country ever gets a ✅. Cameroon ends some warnings hours before their own text does, and Egypt sends few warnings this way, so the answer says that an empty list is not an all-clear, and why.

### Fixed

- **National warnings at the time limit.** A slow national warning list has 40 seconds to load. When the server was busy at the end of that time, it could still ask for one more warning document. It now looks at the clock before it takes up another document, and counts what it did not read as not loaded, as before.
- **The clock of nine towns beside the West Bank and Gaza.** Tulkarm and As Samu had the Israeli clock, and Baqa el Gharbiya, Muqeibila, Meisir, Nehusha, En Gedi, Netiv HaAsara and Erez had the Palestinian one, in answers that find the time zone from the coordinates. They now have their own. The two clocks now differ on two days a year only, next on March 26 and October 30, 2027; on other days only the name of the time zone changes. In earlier years they differed for longer, which matters for past weather.
- **A time zone that Node.js does not know.** If the weather source named a time zone that is newer than your Node.js, current conditions and marine conditions failed, the weather summary had no current section, and the hourly forecast began at midnight and not at the present hour. All of them now use the clock of the place, and so do the heat and frostbite lines of the hourly forecast. No source has sent this. The newest such name is that of Coyhaique in Chile, and on December 25, 2026 the source still called that place Santiago.
- **A damaged time zone in the US station list.** If the first weather station had a number in place of a time zone, alert times read like `6:50 PM UTC+2:3`, and with some other wrong values they were on the clock of the server. Alerts, current conditions and marine conditions now use the time zone of the place. The alerts themselves were always complete. No source has sent this.
- **A lightning connection could stay open after the server stopped using it.** When the server disconnected from the lightning feed while it was still connecting, it reported a disconnect but left that connection open. It now closes it at once.
- **Lightning: a strike shown as 50.0 km away is never SAFE.** With a `radius` of exactly 50 km, a strike at 50.04 km was left out and the answer said SAFE. It now reads ELEVATED, as with any other radius.
- **Lightning: clearer words when you ask for a short time or a small area.** The line under the safety level now names only what the level adds to your request, or the nearest strike when your request leaves it out. `Active Thunderstorm: Yes` now says when it counts strikes outside your request, and `Nearest Strike` says when it is only the nearest of those you asked for.
- **Space weather: storm words that match the number.** A Kp of 7.999 was shown as 8.00 with the words for G3. The words now come from the number shown, so it reads G4 (Severe). A scale text with a line break in it now stays on one line.
- **Rivers in Canada: a missing station is stated.** When Environment Canada's station list gives one station twice in the place of another, the answer now says that a station near you may be missing. A damaged list is asked for again after 15 minutes, not after a day.
- **Rivers in England: a reading that is not a number.** The gauge was called "not currently reported". The answer now says that a reading was sent and cannot be right, and that this does not mean that the level is normal. No source has sent this for a river gauge yet.
- **A new national warning that is marked as an end.** Some weather services put a mark that means "the danger is over" on a new warning. In the national warning lists that the server reads one by one (the Philippines, Mexico, Thailand and 23 other countries), a message with that mark was left out without a word, so the answer could have had a green check. Now, when such a message does not name an earlier one, the answer counts it as an alert that could not be loaded and has no green check. Its text is not shown, because it can also be a true end. An end that names its warning is left out as before. We know of no wrong green check: in the messages that we have saved from these countries, only two are of this kind, both from the Solomon Islands, and both were true ends.
- **Current conditions no longer wait long for a slow snow or drought server.** When the US snow station server did not answer, `get_current_conditions` in the western US and Alaska took 30 to 50 seconds. With `include_fire_weather`, a silent county or drought server held it for up to 55 seconds. The answer now waits 20 seconds at most for the snow part and 12 seconds at most for the drought part, and then comes without them. A source that answers later than that is left out too, and its answer is kept for your next call. A missing part does not mean that there is no snow or no drought.
- **No green check where the warning source does not cover the place.** At three places `get_alerts` and `get_weather_summary` could say "No active weather alerts" with a green check, although the source was not seen to carry all warnings for them. The answer now says that it is not an all-clear, and why. They are the Golan Heights (MeteoAlarm's feed for Israel was not seen to draw a warning area there), the shore of Wake Island (the US National Weather Service has a zone for the sea around it, but none for the island; it refuses most of the island, as before), and San Andrés and Providencia (in Colombia's feed only sea warnings were seen to cover the islands, and no land warning was seen to name them). Warnings in force are listed as before.
- **European warnings: one message sent twice with two levels.** MeteoAlarm sometimes lists one message more than once, and the server shows such copies as one warning. If one copy was yellow and the other orange, only the level of the first was kept. If any copy has a different level or a different event, all copies of that message are now listed and counted as separate warnings, each with its own areas. In the European lists that we have saved, no message was sent this way.
- **European warnings: the highest colour comes first.** A long list shows only the first 10 or 25 warnings. It was ordered by severity, a word that each country uses in its own way: Israel calls some yellow and some orange warnings "Minor". So an orange warning could stand below a yellow one, or be left out of a long list. The list now goes by colour first (red, orange, yellow), then by severity, then by the earliest end. A warning without a known colour is placed by its severity, and never below the yellow ones. No warning leaves the list or the counts. We found this in warnings from a storm in January 2026; we have not seen a real answer that left an orange warning out.
- **An "all-clear" that ends nothing.** A national weather service can mark a message as an all-clear for an earlier warning. If the message named no other message, only itself, or named one without its sender, it still counted as a true end, and the answer could show a ✅. It now counts as an alert that could not be loaded, and there is no ✅ until it expires. When one such message has two texts in the same language, each counts until its own end. In the European list such an entry is shown as a warning. No saved message has this shape.
- **Remote places and Mexico: the reason stays when a part of the feed is missing.** On Fernando de Noronha, in Tierra del Fuego and at other remote places with a national warning list, the answer says why a warning may be missing there. In Mexico it says that the drawn areas leave out parts of the states. Both sentences disappeared when an alert could not be loaded or the list was cut. Now they stay.

## [1.107.1] - 2026-12-25

### Fixed

- **Weather warnings for Iceland were not shown.** Since version 1.74.24 (December 9, 2026), `get_alerts` and `get_weather_summary` could say "No active weather alerts for Iceland" with a green check while warnings were in force. On the morning of December 25 five were hidden, for gales and blizzards. The Icelandic Meteorological Office marks all its warnings with a word that means "the danger is over", and the server believed the word. It now leaves out such an entry only when the entry itself shows that it is over: it replaces an earlier message, and it ends at the time it was sent. Entries at MeteoAlarm's green level, which means no warning, are left out as before. In all the European warnings that we have saved, only Icelandic ones change.

## [1.107.0] - 2026-12-25

### Fixed

- **The lightning safety level when you ask for a short time or a small area.** With a `timeWindow` of 5 minutes, or a `radius` of 2 km, a strike 3 km away and 6 minutes ago was left out, and the answer could be SAFE. The level now always looks at the last 30 minutes and out to 50 km at least, and a plain SAFE needs 30 minutes of watching. The statistics and the list still show only what you asked for. One line says so, and names the nearest strike when your request leaves it out. The server then also listens to the feed for that 50 km. The default call reads as before.
- **Lightning after the feed refuses the connection.** After one refusal the server never tried again, and lightning stayed unavailable until a restart. It now tries again by itself: after 15 seconds and then with longer waits when the feed is overloaded, and every 10 minutes when it does not accept the login or the client.

## [1.106.0] - 2026-12-25

### Fixed

- **Lightning after a lost connection.** When the lightning feed came back but refused a part of your area, `get_lightning_activity` still counted that part as watched, and an hour later could answer SAFE. An area now counts as watched only once the feed has accepted all of it again. If the feed refuses a part, or does not answer for it, the answer is `UNKNOWN (LIVE FEED UNAVAILABLE)`. The lightning section of `get_weather_summary` does the same.
- **Lightning wording when coverage is limited.** With only part of the time window watched, a distant strike could still bring the words "no immediate lightning threat", and its distance was called "a floor". The answer now says that a closer strike may have been missed, and calls the distance an upper limit. When a storm fills the strike buffer, it sends you to official weather services and no longer says to look again in a few minutes. After a lost connection, it gives the time when the feed accepted the area again.
- **Lightning when the feed is down at the start.** If the first two connections failed while two or more areas waited, the feed could later send strikes for an area that the server had stopped counting, and that area stayed unwatched. A waiting area now asks for its strikes only once the feed is connected.
- **Rivers in Canada when the country lookup fails or is slow.** The answer then comes from the flood model or lists only US gauges, and it did not say so. It now says that no Canadian gauge was read and how to ask for them. US cities near the border, such as Detroit and Seattle, get the same note while the lookup gives no answer, because the server cannot tell them apart then.
- **Damaged source data, second part.** An hour with an unreadable time made the whole air quality forecast fail; such hours are now left out, and the answer says how many. A model comparison or ensemble forecast shows a day with an unreadable date as `Date not given`. When Node.js does not know the name of a time zone, a stored forecast no longer keeps yesterday as its first day after midnight, also in the weather summary. No source has sent either of the first two.
- **The saved-locations file.** A file edited by hand to nearly 16 MB could be saved larger than the server can read, and every later call was then refused. The server now writes it in a shorter form, or refuses the save and leaves the file as it was. If the settings folder and the file in it are both links, a save now always goes to the file that is read; it could replace another file. The optional analytics salt file can now be a link too: the link stays.

## [1.105.0] - 2026-12-25

### Fixed

- **Past weather for today in Asia, Australia, New Zealand and the Pacific.** Asking for today's weather so far was refused as a future date until the date had also begun in UTC: until 9 AM in Tokyo, 11 AM in Sydney, and for an hour or two after midnight in much of Europe. It now works from midnight at the place on. In places such as India and Nepal the first value of a day comes 30 to 45 minutes after midnight, and until then the answer says so. An end date that has not begun yet is now refused with the date at the place, not the UTC date.
- **Rain and snow "in the last hour" at US stations.** Between two hourly reports a station can send an extra one, and its amount counts only from the last hourly report. Current conditions called it the last hour: 2.3 mm that fell in 14 minutes, when the hour before had 8.9 mm. That line now says "Since the last hourly report (an hour at most)", and the amounts of the last hourly report follow with their time, when it is at most 90 minutes old and at most an hour before the report shown. An amount that the weather service marks as rejected or questionable is no longer shown; none was seen.
- **Weather warnings in Europe when MeteoAlarm is slow.** The full list of a country can be too slow or too large to load, and the answer was then only an error. The Swiss list was the nearest to that: on December 24 it took 16 of the 30 seconds that it may take. The server now uses MeteoAlarm's short list in that case. The answer says so, says which warnings that list leaves out (those that start after tomorrow and those with no end time), and never gives an all-clear. When the full list arrives, it is always the one used. Such an answer takes about 30 seconds, at most about 40.
- **What MeteoAlarm asks us to show.** Every answer with European warnings now has the link to MeteoAlarm and its notice about delays. The short form (`detail: "summary"`, also in `get_weather_summary`) now says when the warnings were issued. Eleven more national weather services are named, among them those of Italy, Hungary, Bulgaria, Serbia and Ukraine.
- **When European warnings cannot be loaded,** the error now says that this is not an all-clear and where to find the official warnings.

## [1.104.0] - 2026-12-25

### Fixed

- **The server no longer sends you to a tool that is switched off.** The default set of six tools does not have the saved-location tools or `get_historical_weather`, but error messages and tool descriptions still said to use them, and such a call is refused. A sentence like that now appears only when the server has the tool. With `ENABLED_TOOLS` set to `standard`, `full` or `all`, the tool list is the same as before, and with all tools on every answer is too.
- **The clock of border towns.** About 1,450 towns near a time zone border, among them Ciudad Juárez, Dandong, Jayapura and Dili, had the clock of the neighbour in some answers, such as airport reports, river levels, fires and past weather. They now have their own. So have 30 towns in Cuba, Saint-Pierre and Miquelon, Danmarkshavn, Yuma, Ceuta and Cochrane in Chile. In Saint-Pierre and Danmarkshavn past weather also refused today's date as a future one just after midnight.
- **Places that changed their clock rules in 2026.** Havana, and on an older Node.js also Vancouver, Edmonton, Winnipeg and Morocco, had times one hour off: today's date was refused just after midnight, past weather in Havana had an hour too many on November 1, 2026, an hourly forecast began with an hour that was over, and twilight and moon times did not fit the sunrise. They now have the present clock. Where Node.js does not know the new rule, such a time reads `GMT-7` in place of `PST`.
- **Forecasts over a clock change.** When the clocks change inside a forecast, the hours after the change were one hour off, and one hour stood twice or was missing. The hourly forecast, the air quality forecast, the 15-minute table, and sunrise and sunset now show the clock of the place on each day. An hour that comes twice names its zone, such as `1:00 AM MDT` and `1:00 AM MST`. The weather source counts all days of a forecast on one clock, so the daily forecast now says which days are up to one hour off.
- **Hours in India, Nepal, Adelaide, Newfoundland and other places with a part-hour time zone.** Hourly forecasts there stood 30 to 45 minutes too early. They now read `5:30 PM` in place of `5:00 PM`, also in the heat and frostbite lines.
- **Climate normals computed from Open-Meteo** counted UTC days, not the days of the place. In Denver the average high was 1.5 °F too warm over the year, and up to 5.6 °F on one day. They now use the days of the place. This concerns places outside the US, and US points with no station near. The table of each place is loaded once more after the update, which counts as about 235 of the 600 units a minute and 10,000 a day that Open-Meteo gives free. With many places, normals can be missing for a while.
- **Damaged source data.** An hour with an unreadable time in an Open-Meteo forecast has the heading `Time not given`, no longer a made-up date, and a number too large to read in a US station report counts as missing. No source has sent either.

## [1.103.0] - 2026-12-25

### Fixed

- **How much rain or snow has fallen at US stations.** The newest report of a US station often says "Rain" or "Snow" and gives no amount, because its short 5-minute reports cannot carry one. Current conditions then showed no amount at all. They now show the amounts of the station's last hourly report, at most 90 minutes old, and each line says when its hour ended. When that report has no amount either, the answer is as before; that does not mean that it was dry.
- **Space weather warnings that left the list too early.** When NOAA extended a warning from a later time, the first warning disappeared at once, and the answer could say "none in effect". It now stays until its own end, or until the extension starts. A watch or warning that NOAA cancels and then issues again under the same number is shown again. A warning also stays for the whole of its last minute. None of these was seen in a real answer.
- **Boreholes in England are not river gauges.** The Environment Agency gives 49 groundwater stations the river name "Groundwater Level", so they were counted and listed as river gauges and could push a real one out of the list. They now stand in the section for stations with no river name, marked "not a river level".
- **Three impossible river levels in England.** Downham Lane read 27.65 m below its own zero, and Penryn Trelawney Park and Ferring Outfall had the same fault. The answer now says that the reading cannot be right and shows no level.
- **"The nearest river gauge that was found" was not always the nearest.** When no gauge in England is inside the radius, the answer now says that a gauge was found outside it, how far away it is, and that another may be nearer.
- **Gauges that were not read are now stated.** When the country lookup fails for a point in or near Great Britain, the answer comes from the flood model; it now says that no measured gauge was read and how to ask for them. When an entry in the Agency's list cannot be read, a note says that a nearer gauge may be missing.

## [1.102.5] - 2026-12-24

### Changed

- **Internal: the npm package is now published from a job of its own.** One job builds, tests and packs it, and a second one publishes that same file. No change to the published package.

### Fixed

- **Remote hosting:** a request with a broken `Content-Type` now gets status 415, and a body that does not match its `Content-Encoding` gets 400. Both were answered with 500, as if the server had failed. Nothing ran in either case.

## [1.102.4] - 2026-12-24

### Changed

- **What the marine tool promises.** The description of `get_marine_conditions` offered "a safety assessment" and named "safe to boat". Its safety line looks at wave height only, so the description now says "one line of advice, judged on wave height only, not on wind, currents or storms".
- **More wrong names for a place are refused.** A place sent only as `station_id`, `icao_code`, `loc`, `q`, `locations`, `coordinate` or `cities` was ignored, and the server's default place answered. It is now an error that says which names to use, as for `city` or `location`.
- **Traces of rain at US stations.** NWS sometimes sends a trace as 0.1 mm, which read "trace" in inches and "0.1 mm" in metric. Every amount under 0.127 mm, less than a US station can measure, now reads "trace" in both.

### Fixed

- **Sunrise at midnight in the polar night.** In places such as Tromsø in December or McMurdo in summer, the daily forecast gave "Sunrise: 12:00 AM" and "Sunset: 12:00 AM". One line now says that the sun stays below, or above, the horizon all day.
- **Heat lines under the wrong period.** Just after midnight, a US daily forecast starts with "Overnight", and the heat line and the NWS HeatRisk word of the coming day stood there. They now stand under the day. A frostbite line stays under the night, because the coldest hour can be then.
- **Severe weather notes.** The note "this forecast is not from NOAA" also stood in answers that name a NOAA model. It now says that the chances come only with the official forecast of the National Weather Service. When the chances could not be read, the note now says that this is not an all-clear and where to find warnings.
- **Very long lists of severe weather values.** The server reads at most 500 values of one NWS list and took the highest of them as the whole answer. It now says "at least", or that the chance is unknown, because a later value can be higher.
- **A US forecast that does not say which periods are days** no longer reads "NOAA publishes a 0-day forecast".
- **An hourly forecast with no time zone in the source's answer** printed "Timezone: undefined". It now names the zone of the place.
- **Airport reports with gaps.** A cloud layer with a height and no amount printed "null at 700ft". It now reads "Cloud at 700ft (cover not given)". The code for a tornado or waterspout nearby, or with rain, read "heavy funnel cloud"; it now says "tornado or waterspout". An empty weather text has no line any more.
- **US past weather reports with nothing to show** printed a time and nothing below it. They now say that the report gives no temperature, conditions, wind, humidity or pressure.
- **Dates of saved places.** A place whose saved date is missing or damaged in the file showed "Invalid Date" or a day in 1969. It now shows "not known".
- **Current conditions in Anchorage with a long `API_TIMEOUT_MS`.** At 50 seconds or more, `source: "noaa"` gave an error without asking for the nearby stations. It now asks.

## [1.102.3] - 2026-12-24

### Changed

- **A smaller npm package.** It no longer holds the source maps, which point at files that the package does not have, nor the contributor commands for weather sources. It has about half as many files. No answer of the server changes.
- **Internal:** tests now cover some paths of the alert, lightning, wildfire, sign-in and saved-location code that none reached before, and nine more files have a coverage floor.

### Fixed

- **Past weather for today listed hours that had not happened yet.** Outside the US, and in the US when NOAA has no answer or the range starts more than 7 days ago, `get_historical_weather` gave a row for every hour until midnight under the title "Historical Weather Observations". Those later hours were a forecast, and the degree days, the strongest gust and the snow line counted them. The rows now end at the present hour of the place, the header counts only those rows, and a note says that the day is not over and that the newest hours are model values.
- **Past weather on the other side of a clock change was one hour off.** The archive prints a whole answer on the clock of the day when you ask. So `get_historical_weather`, asked in December for July 1 in Denver, gave the weather of 4 PM under "3:00 PM", and the day ran from 1 AM to 1 AM. Asked in summer, winter days ran from 11 PM to 11 PM. Hours and days now follow the clock that the place had on that day, and such an answer names the time zone. On the day when clocks change, an hourly answer has 23 or 25 rows, and the hour that occurs twice has the zone's short name. In a long range each daily value is still for 24 hours, so a note names the days when the clocks changed. The time zone is the one that the archive names for the place, so a town near a border of zones, such as Yuma or Ciudad Juárez, gets its own clock; this can take one more small request a day for a place. Nothing changes for a place with no clock change, or for dates on today's side of it. A few border towns still answer as before, one hour off: those where the server's own zone list names a zone with no clock change in the range, such as Cochrane in Chile. For a few places with new clock rules (Vancouver, Edmonton, Winnipeg, Morocco) this needs a Node with time zone data `2026e` or later; an older one answers as before.
- **A long range that ends today.** With 32 days or more, the row of today mixed past hours and forecast. Today is now left out, and a note says so. Ask for today alone to see its hours so far.
- **A start date that has not begun, outside the US.** Asking for tomorrow, by the clock of the place, was refused only in the US. It is now refused everywhere, and the error names the current date at the location.
- **The "5-day delay" in the rest of the documentation.** v1.102.1 corrected the error text and the client guide. The other pages now also say that it has values up to the present hour, and that the newest can still change. The error for a refused request no longer names "5 days ago" as the last valid date.
- **One request fewer near the Canadian border.** `get_air_quality` no longer asks Environment Canada for its list of communities when a saved or geocoded place is known to be outside Canada, such as Detroit. The answer does not change.
- **Real station reports for south and west Alaska.** NWS gives no station list for Anchorage, Kodiak, Bethel, Unalaska and the rest of that area, so current conditions came from a model there, and `source: "noaa"` was an error. The server now asks for the stations of the NWS forecast office and shows the nearest one within 25 km (15.5 mi), with its name, its distance, its height and the time of its report. A station that is farther away, has had no report for 6 hours or gives no temperature is not used: the answer is then the model with its note, as before. Recent past weather still comes from the Open-Meteo archive there. Nothing changes at a place that has a station list.

## [1.102.2] - 2026-12-24

### Fixed

- **Weather warnings for the Netherlands.** `get_alerts` failed for every point in the Netherlands, because MeteoAlarm's feed for that country had grown to 38 MB and could not be read in time. The server now reads MeteoAlarm's short list and the warnings that it names, which takes about a second. That list leaves out warnings that start after tomorrow and warnings with no end time. So an answer for the Netherlands says this, gives the time of the list, and never gives an all-clear, even when nothing is in force. When the list cannot be read or is more than three hours old, the answer is an error that names the warning pages of KNMI. The answer also carries MeteoAlarm's link and its notice about delays. The other countries are unchanged.
- **No all-clear in Canada where Environment Canada has no forecast zone.** Environment Canada's public alerts stay in its public forecast zones, and about 38 % of Canada's land has none, most of it in the Arctic. `get_alerts` still said "No active weather alerts for this area" there, for example at the Mary River and Diavik mines. An empty answer now says that this is not an all-clear, and why. It is the same at sea north of 50° N, such as in the middle of Hudson Bay. The alerts are read and shown as before, and nothing changes at a place that has a zone.
- **Warnings that name Tierra del Fuego.** On December 22, 2026, SMN Argentina sent warnings whose text names Tierra del Fuego while their drawn areas lie elsewhere. At Ushuaia the answer only counted them. Such a warning is now shown there with its description, once for each text. A line says how many warnings had the same text, and the answer says that it may apply and that this is not an all-clear.
- **Places with no alert source.** The answer "Weather alerts are not yet available" now also says that no public weather warnings were checked and that this is not an all-clear. When the country of the point could not be looked up, it says to ask again in a few minutes.
- **Long lists of US alerts.** NWS sends at most 500 messages in one answer. With `active_only: false` and 500 messages or more, the answer now says that older ones may be missing and that one of them can still be in force.
- **The word "elsewhere" at remote places.** When a national feed could not be read whole, the answer at a remote place such as Ushuaia or Fernando de Noronha called every warning "elsewhere" in the country. It now says that none is drawn over the point. The note for Isla del Coco now speaks of an earlier check.
- **A US warning that the weather summary did not put first.** `get_weather_summary` asks for the life-threatening alert banner first, and its alerts section asks the weather service again later. With the cache off, or when the first request failed, the section could show a tornado warning with no banner at the top. The summary now also looks at the list that its alerts section got, with no extra request. A banner that is already there stays. When the list is empty under such a banner, the section says that the two were read a moment apart and do not agree, and that this is no all-clear.
- **Unclear warning messages.** Five odd forms of a warning message could hide a warning or give a false all-clear. None of them was found in about 31,000 recorded messages, and the answers for all of those are unchanged. A status, type, end time or response that is broken into pieces is now unreadable, so it ends no warning. The same holds for the reference to another message. An update with no content no longer replaces the old warning; it is counted as not loaded. When a message has an empty text in the preferred language and a full one in another, the full one is shown. A message that names another one only in part no longer ends a later one. A second text in the same language in one message is counted as not loaded while it is in force. A US message marked as a test, but with a damaged event code, now counts as real, also when a clean test code stands before it.

## [1.102.1] - 2026-12-24

### Fixed

- **A section or a warning that went missing because of a closed connection.** The server keeps connections open to use them again. When a weather source closed one just as the next request was sent, that request failed although the source was up. A section could then be missing, or a warning counted as not loaded. The request is now sent once more on a new connection, inside the same time limit. If that fails too, the answer says the same as before. Sources that limit how often they may be asked are not asked twice.
- **What an England river level is measured from.** `get_river_conditions` said "above the gauge datum" for levels whose zero point the Environment Agency does not state, and nothing at all for levels with no stated unit. Each level now says what is known about its zero point, and that the number may not be the depth of the water. Bugbrooke, for example, reads 75.86 m above the gauge's own zero. A level measured downstream of a structure now says so. No level, order or count changes.
- **England river readings that cannot be right.** A reading dated next year, with no time zone, on a date that does not exist, or with an impossible value or unit could hide a good level and read "just now". Such a reading is now left out, and the answer says so. It does not say that the gauge reports nothing, and the gauge stays in the list and in the count. A level whose time is 5 to 70 minutes ahead of the clock is shown with an unknown time. Neither that level nor one shown in place of a reading that is left out is compared with the typical range. No such reading at a river gauge has been seen in real data.
- **Names of England river gauges.** Every river name and place name is now one clean line. Twelve gauges lose a double space.
- **The "5-day delay" of past weather, in an error text and the client guide.** The archive has no such delay: it has values up to the present hour. The error text and `docs/CLIENT_SETUP.md` no longer say so.
- **The order of two Canadian river stations at the same distance** no longer depends on the language of the computer.
- **Dependencies:** `@modelcontextprotocol/sdk` 1.32.3, `mqtt` 5.18.0 (optional) and `hono` 4.13.27. The last one closes a low advisory (GHSA-fchq-xxfc-3c5m). The advisory is about AWS Lambda adapters, which this server does not use.
- **The publishing guide** no longer tells maintainers to run `npm publish` by hand. The pushed tag publishes the package.

## [1.102.0] - 2026-12-24

### Added

- **Levels of England stations with no river name.** The Environment Agency gives no river name for about a thousand of its level stations, and `get_river_conditions` did not show their levels. About 700 of them report one, such as the River Wey at Unstead Sluice. They are now in a section of their own after the river gauges, with their number, name, distance, level and age. The Agency does not say which water they measure, and some are at pumping stations, boreholes, reservoirs or the coast. So each line says that the water body is not stated, and none is given as a river level. The Agency publishes no typical range for them, so no level there shows whether there is a flood. The river gauges, their order and their count do not change. Where no river gauge is inside the radius, the answer now shows these stations and still says that it is not an all-clear. Stations with no current level that can be shown are counted in a note.

### Fixed

- **Notes that name a tool which is switched off.** With an `ENABLED_TOOLS` list that leaves out `get_alerts`, seven notes and the server's instructions still told the assistant to call it, and the call was refused. One of them is the life-threatening alert banner. They now name an official website, or the national weather service. The banner still appears. Nothing changes when the tool is on, as it is in every preset.
- **Internal: unused code removed.** 23 functions that no part of the server called are gone, with the tests that covered only them. One of them merged warnings in a way that could hide a live one. The usage analytics no longer have a field for tool parameters, which nothing filled. No answer, request or setting changes.
- **Empty hours and days at the end of a long forecast.** At 16 days the model can run out of values before the range ends. The list then ended in headings with only a time, or in a day with only sun times. In Tromsø this was 22 hours. The list now ends at the last hour or day with a value that this list shows, and a line below it says how many were left out. A gap in the middle of a list is still shown.
- **Two days with one label.** With more than 7 days at `detail: "summary"`, `compare_models` and `ensemble_spread` listed each weekday twice, and "High through Mon" did not say which Monday. The labels now have the date, such as `Wed, Dec 30`. Up to 7 days nothing changes.
- **Moon and twilight times on days when the clocks change.** In New York on March 8, 2026, `include_astronomy` gave a moonrise at 12:41 AM that belongs to March 9, and on November 1, 2026 it said that there is no moonrise, although the moon rises at about 11:14 PM. The search now covers the real local day, also in Havana and the Azores, where a date can have two midnights. When only the dawn or only the dusk is missing on a date, it now reads "none" and no longer "none (polar day)" or "none (polar night)".
- **The confidence word of `ensemble_spread`.** An answer could say "spread up to 4°F" and still "Moderate", although up to 4°F is the tight band, because the word used the number before rounding. It now uses the number that is printed. The word can only become more confident by this, never less: on some days "Low" becomes "Moderate" or "Moderate" becomes "High".
- **Climate normals beside a US evening forecast.** With `include_normals`, a forecast that starts with "Tonight" compared tomorrow's high with today's normal. A US forecast is now compared only with the periods of its first date, so an evening answer shows the low departure and no high departure.
- **Advice that changed nothing.** For a US hourly forecast of 2 days, the answer said to use `detail: "full"` for more hours, but `full` shows the same 48 hours. The note now appears only when `full` shows more, and it names the number of hours that `full` shows.
- **A forecast with no readable time zone or elevation.** The days were headed "Invalid DateTime", or the moon times were those of another zone, and the elevation read `NaNft` or `0ft`. The answer now uses the time zone of the place and leaves out the elevation line. This has not been seen in a real answer.
- **A US forecast entry with nothing under it.** An entry with no name, no time and only a value that you did not ask for printed "Time not given" and nothing more. It is now left out, and a line says so. This has not been seen in a real NOAA answer.

## [1.101.5] - 2026-12-24

### Fixed

- **Dates and times on a computer not set to US English.** The server took the language of the computer. On a German or a British one, `12h` gave 24-hour times, and dates and headings came in that form, such as `21. Dez. 2026, 16:45` and `Montag, 21. Dezember`. This was so for alerts, the alert banner, rivers, marine conditions, current conditions and forecasts. The population in `search_location` also followed the computer, such as `1.234.567`. All of them are now the same on every computer: `Dec 21, 2026, 4:45 PM`. With a language setting that is not valid, such as `LC_ALL=none`, many answers were only the error "Incorrect locale information provided"; they now answer as usual. Nothing changes on a computer set to US English, or in the container image.
- **River gauges outside the search radius in England.** The Environment Agency answers a radius search with a square, and the server listed and counted the gauges in its corners too. A 25 km search at York said 68 gauges when 45 are within 25 km. Gauges outside the radius are now left out of the list and of every count. When none is left, the answer says how far away the nearest one that was found is. At the 500 km maximum an empty answer no longer says to try a larger radius.
- **A damaged gauge list from England.** If part of the Agency's list cannot be read and no readable river gauge is inside the radius, the answer is now an error, and never that there are none. That includes a gauge whose river name cannot be read, which the server took for a tidal gauge. A gauge with two river names is now listed with both. No such gauge has been seen so far.
- **England level stations with no river name.** The Environment Agency gives no river name for about a thousand of its level stations, and the server called all of them tidal or coastal. Most are not: one is on the River Wey at Unstead Sluice. A station is now called tidal only when it has a tidal measure. When only stations with no river name are inside the radius, the answer says how many there are and names the nearest one that is not tidal, with its distance. When river gauges are listed, one line says the same about the stations that are not. Their levels are not shown yet.
- **England gauges with an impossible position.** A gauge whose published position is outside Great Britain, or much too far from the search point, now counts as an entry that cannot be read. It is no longer taken for a gauge outside the radius. No such gauge has been seen so far.
- **England gauges with two names.** The gauges at Knaresborough, Erith and Ilfracombe each publish two names, and the heading showed only the river. It now shows both names.
- **A repeated river station in Canada.** If Canada's station list holds one station number twice, the station is now listed and counted once. No such list has been seen so far.
- **A weather warning whose status cannot be read.** Each warning of a European or national feed says whether it is real or a test. When that word was damaged, the server left the warning out and could answer that nothing was in force. Such a warning is still not shown, because it can be a test, but it is now counted as one that could not be loaded, and the answer gives no all-clear. No live warning was seen with this fault.
- **A test message with an unusual status field.** In the national feeds, a test whose status field had an extra attribute, or was given twice, was shown as a real warning, and a test cancellation in that form ended a real one. Such a message is now counted as one that could not be loaded, and it ends nothing. No live message was seen in this form.
- **A warning whose end time is not certain.** An end time on a date that does not exist, such as 30 February, or with no time zone could end a warning too early. The warning now stays in the answer until the publisher removes it, and an update with such an end time no longer hides the warning that it replaces. In Nigeria, Thailand, the Solomon Islands and Tanzania, the answer also says that the end of the warning is not certain, and nobody in the country gets an all-clear while it is listed. A time with no zone is now shown with `(time zone not given)` and not as UTC. No live warning was seen with such a time.
- **An all-clear at remote places that the national alert source may not serve.** `get_alerts` could say "No active weather alerts" with a ✅ at places that the national source has not been seen to serve. They are Fernando de Noronha and the other ocean islands of Brazil, the Kermadec and subantarctic islands of New Zealand, Guadalupe and the Revillagigedo Islands of Mexico, Isla del Coco of Costa Rica, Tierra del Fuego in Argentina with Ushuaia and Río Grande, and Alert, Eureka and Sable Island in Canada. The answer there now says that this is not an all-clear, and why. The source is still read, and a warning that covers the place is still shown.

## [1.101.4] - 2026-12-24

### Fixed

- **Warnings of the mainland in overseas territories.** In Réunion, the French Caribbean, French Guiana, French Polynesia, New Caledonia, Aruba, Curaçao, Bonaire, Svalbard and the other overseas places of France, the Netherlands and Norway, `get_alerts` and `get_weather_summary` showed the warnings of the European mainland. When the mainland was quiet they showed a ✅, whatever the weather was there. The European feeds do not cover these places. The answer now says that no warnings were checked there and that this is not an all-clear, and for nearly all of these places it names the official warning service. With a `GOOGLE_WEATHER_API_KEY`, Google is asked, and its answer there never shows a ✅.
- **Google alerts for a neighbouring point.** With a `GOOGLE_WEATHER_API_KEY`, two points less than about 1 km apart shared one answer for 5 minutes. Near a border, or at the edge of a warning area, the second point could miss its own warning or show one that was not for it. Each point now gets its own answer. This can make more requests to Google. The fault was older and could occur in every country that Google answers for.
- **Internal: the tests give the same result in any shell.** The offline tests now ignore the server settings that are set in the shell, such as `WEATHER_TIME_FORMAT`. The live test of NOAA's 6-10 and 8-14 day outlooks asks again when the map server sends an unusable answer, and a new live test compares each day's highest wave with its hours. No change to the published package.
- **The wind unit of a US forecast.** `get_forecast` ignored `wind_speed_unit` in the US and printed the unit of NWS, so a request for knots gave mph. The wind lines now use your unit. The NWS text under each period stays as NWS wrote it, and one line says which unit it is in when the two differ.
- **A US forecast with nothing in it.** If NOAA sent a forecast with no periods, the answer said "0 periods" as if that were complete, and the server kept it for 2 hours. It now counts as a failed forecast: you get Open-Meteo or MET Norway with a note, or an error with `source: "noaa"`, and the next call asks NOAA again. The error keeps the alert banner, the SPC outlook and the Hazardous Weather Outlook that you asked for. It names what it does not show, such as snow and ice amounts, and says that this is not an all-clear. An hourly forecast that holds only fields it does not print counts as empty too. This has not been seen in a real NOAA answer.
- **Missing fields in a US forecast.** A period with no wind printed "undefined undefined", and a missing temperature printed "undefined°undefined". A line that cannot be read is now left out, and so is an entry with nothing in it, with a line that says how many. A heading never says "Invalid Date". A temperature in a unit that you did not ask for is no longer compared with the climate normals. This has not been seen in a real NOAA answer either.
- **A forecast lost to one date.** With `include_astronomy`, a first date that could not be read gave only an error from a library, and any alert banner was lost. The forecast and the banner now stay, and one line says that moon and twilight lines can be missing. A time with no date, or a date that the calendar does not have, is no longer read as another day. This was found in a test, not in a real answer.

## [1.101.3] - 2026-12-24

### Fixed

- **A trace of rain or snow in the US.** When a US station recorded a trace in the last 1, 3 or 6 hours, `get_current_conditions` printed `0.00 in`, which reads as none. It now reads `trace`. So does any amount too small to show in your unit.
- **A tornado in an airport report.** With `source: "metar"`, the code `+FC` read "Heavy funnel cloud". It is the code for a tornado or a waterspout, and the report now says so. A pressure, cloud height or elevation that the source leaves empty is now left out and not printed as 0. None has been seen so far.
- **Current conditions and recent past weather in south and west Alaska.** For Anchorage, Kodiak, Bethel and the other places in the area of the Anchorage office, the National Weather Service now gives a station list with no station in it. `get_current_conditions` and `get_historical_weather` for the last 7 days answered with an error, and the current section of `get_weather_summary` was missing. The answer now comes from Open-Meteo and says so. With `source: "noaa"` it is still an error, and its text names the other sources. An empty list is asked for again after 15 minutes, not 24 hours. A station list that cannot be read gets the same fallback, and is asked for again on the next call; before, it could show a program error for 24 hours.
- **The header of past weather ran together.** In a client that renders Markdown, the period, location, count, degree days and source of `get_historical_weather` were one paragraph. They are now a list, one item for each line.
- **A range of 32 days.** It gave hourly rows, and the last day could never be shown, because `limit` stops at 31 days of hours. It now gives daily summaries for all 32 days. The limit for hourly rows is 31 days, both dates included, as the documentation says.
- **Which hours are shown.** When `limit` cut an hourly answer, it said "168 (of 720 available)" and not which hours. It now names the first and the last hour shown.
- **"Not yet rated" for an old tornado.** NOAA's preliminary storm reports never get the final rating, so a tornado of 2012 was still "not yet rated". The line now says "no rating in the rating field". The comment of the report can still name a rating.

## [1.101.2] - 2026-12-24

### Fixed

- **Recent past weather in the US used the wrong day.** For the last 7 days, `get_historical_weather` read a date as a UTC day. So the evening of the day you asked for was missing, and the evening before was in its place. A date now means that day at the location, from midnight to midnight.
- **The oldest recent day.** In a US evening, the oldest of the last seven days came from model data, although NOAA still had the station's rows. It now comes from the station.
- **A date that has not begun in the US.** In a US evening, asking for tomorrow gave rows from today. It is now refused, and the error names the current date at the location.
- **The hour that comes twice.** When clocks go back, 1:05 AM comes twice and both headings were the same. Recent US rows now name the zone in that hour, as in "1:05 AM MDT" and "1:05 AM MST".
- **Humidity and pressure in recent US rows.** The documentation promised both, but the rows had neither. They now show humidity, and sea-level pressure when the station sends it.
- **Just after midnight in the US.** When the station had sent no report yet for a day that had just begun, the answer gave reasons that did not apply. It now says that the day began less than 2 hours ago and that there is no report yet.
- **A test from the US weather service that looked like a real warning.** The National Weather Service also sends test messages. On December 17 one of them was a Tsunami Warning for the coast from California to Alaska. For such a message, `get_forecast`, `get_current_conditions` and `get_weather_summary` showed the life-threatening alert banner. Now a test never sets off the banner. When there is no real alert for the banner, a short notice says that the message is a test. A real alert always comes first; before, a test that stood first in the list could take its place in the banner.
- **Test messages in the list of US alerts.** `get_alerts` listed a test like any other alert, and in Montgomery County, Maryland, a test is always in the list. Each test is now marked `TEST, not a real alert`, stands after the real alerts and is counted apart from them. No message is left out. When there are only tests, the answer says so and says that it is not an all-clear. The same holds for messages that the service marks as an exercise, a system message or a draft. A message whose status is missing or cannot be read is still shown as a real alert.
- **Many tool calls in one request to the remote server.** One POST to `weather-mcp-http` could hold 100 tool calls, and a proxy's request limit counted them as one request. A POST with more than 10 tool calls is now refused with status 400, and none of them runs. Smaller batches work as before, and current MCP clients do not send batches.
- **Two ways around the request limits of the remote server.** A signed-in caller could pass the 256 KB limit of `weather-mcp-http` with a no-break space in the `Content-Type` header. That request is now refused with status 400. Also, the calls of a client that closed the connection while its token was checked still ran. Now none of them runs.
- **A login server that answers with something that is not a key set.** `weather-mcp-http` told callers that their token was invalid, so they had to log in again. They now get the outage answer, 500, as for a login server that does not answer.
- **A server that stopped answering, or never ended, when nobody read its log.** When a client closed the server's error output (stderr) and went on using the server, a few failed calls were enough to stop all answers. When a client was killed during a request, the server could run on at full CPU and ignore a stop signal. The server now goes on answering, and it ends as it should. The remote server (`weather-mcp-http`) had the same fault. A log line that cannot be written is dropped.

## [1.101.1] - 2026-12-24

### Fixed

- **Place names in Argentina.** A few heat warnings showed a broken character in place of `Ñ`, for example in the name of Añatuya, because SMN writes that letter in another encoding than the file declares. The name is now readable. It is printed as SMN writes it (`AÑatuya`).
- **Argentina after many other countries.** Warnings read for many other countries could push Argentina's warnings out of the server's memory, and SMN does not let them all be read again at once. The next answer for Argentina then missed some warnings, and said so. Argentina's warnings now have a cache of their own.
- **The lightning words in the severe weather section.** `include_severe_weather` on `get_forecast` called NWS lightning level 1 "Low", but NWS defines it as no thunderstorms. Levels 2 to 6 were called "Moderate" to "Very High", which are not NWS's words. The line now says what NWS says, such as "Isolated thunderstorms (NWS level 2 of 6)". Level 1 prints no line, and level 6, dry lightning, has a line of its own and no longer hides a level 5. If a level could not be read, the answer says so.
- **A severe weather chance that cannot be right.** A chance outside 0 to 100, or in a unit other than percent, was printed as it came, such as "130% chance". Such a value is no longer used. The answer shows the highest chance that can be read as a lower bound, such as "at least 90% chance", and says that it can be higher. If no chance above 0 can be read, or the unit is wrong, it names the chance as unknown. A value whose time cannot be read was left out without a word, and now counts in the same way. No such value has been seen from NWS so far.
- **Severe weather chances without a NOAA forecast.** They come only from NOAA. Outside the US, in Guam and American Samoa, and for the 15-minute, model comparison and ensemble views, the option was ignored without a word, which could read as no risk. The answer now says that no chances are shown, and that this is not an all-clear.
- **A named pipe in place of a file of the server.** With a named pipe at `~/.weather-mcp/locations.json`, the first tool that read your saved locations waited for ever, and every other tool with it; with the lightning tool on, the server did not even start. With one at `~/.weather-mcp/analytics-salt` (only when analytics is on at the `detailed` level), the server did not start. The server now refuses the pipe and goes on: a saved-locations tool says that the path must be an ordinary file, and analytics uses a new salt in memory for that run. It also refuses a `locations.json` over 16 MiB and a salt file over 64 KiB. The file is never changed, and a linked `locations.json` still works.

## [1.101.0] - 2026-12-24

### Added

- **The rest of today in the space weather outlook.** The Kp outlook of `get_space_weather` began with tomorrow, so a storm forecast for later today was not in the answer. Its first line is now the rest of the current UTC day, with NOAA's forecast scale for the whole day. When NOAA's file does not give some or all of the periods left, the line says so.
- **Space weather warnings that have not started yet.** When SWPC issued a warning that starts later, the answer could say that no warning was in effect and not name it. Such a warning now has its own list with its start time. This is rare: most SWPC warnings start when they are issued.

### Fixed

- **A space weather warning in force that was not shown.** SWPC can correct an extended warning by issuing it again under the same serial number. The server read such a warning as replaced by itself and left it out, so the answer could say that no warning was in effect. On December 24 it left out two that way, for a K-index of 4 and of 5. The corrected warning is now listed, with its corrected end time.
- **A space weather warning listed more than once.** NOAA's message log can hold the same message several times. The answer now reads it once.

## [1.100.20] - 2026-12-23

### Fixed

- **Severe weather chances that NWS does not give.** `include_severe_weather` on `get_forecast` promised wind gust and tropical storm chances, but NWS often sends no values for them. The answer was silent about it, or had no severe weather section at all, which could read as no risk. It now names each chance that NWS does not give, as unknown and not zero, and says when there is nothing to show. The lines with values are unchanged.

## [1.100.19] - 2026-12-23

### Fixed

- **Wide river searches in England.** The Environment Agency does not sort its station list by distance, and the server kept only the first 1,000 stations. So a wide search could name the wrong nearest gauges: with a 200 km radius near Coventry it named one 12.8 km away and left out five that were nearer. The whole list is now read. If the Agency ever sends more than 10,000 stations, the answer says that it cannot name the nearest gauges, and never that there are none.
- **Two river gauges with two positions.** The gauges at Knaresborough and Ilfracombe each publish two positions, and the server could not place them. Each was missing from the list of nearest gauges, and could put the other gauges in the wrong order. Both are now listed by distance.
- **A partial station list from Canada.** The server now notices two more signs that Canada's station list is not complete, and then says so and does not name a nearest station. No such list has been seen so far.

## [1.100.18] - 2026-12-23

### Fixed

- **The dates beside a US snow or ice total.** They always ran to the last day you asked for, but many NWS offices publish snow and ice for about three days only, and none for more than about seven. Buffalo's total read "Dec 23 - Dec 30" when the amounts ended on Dec 27. The last date is now the last day that the NWS amounts cover. The amounts are unchanged.

## [1.100.17] - 2026-12-23

### Fixed

- **The error log no longer holds a caller's own words.** The record of a failed tool call had the tool name and every argument name as sent, and a made-up one can hold a place. It now names only tools and arguments that the server has. If you read the log by program: another tool name is `unknown`, and the new field `extraArgCount` counts the other arguments.
- **A call with no `arguments`.** In 11 tools it failed with "Cannot read properties of undefined". It now works like an empty object: the default location answers, or the error says what to send.
- **`get_weather_summary` with an unknown unit.** A value such as `units: "kelvin"` gave a summary whose sections read "unavailable", and with `include: ["alerts"]` it was ignored. It is now one error that lists the accepted values, before any request.

## [1.100.16] - 2026-12-23

### Fixed

- **A place under the wrong parameter name.** With a default location set, `get_alerts` with `city: "Paris"` answered for the default place, and could say that no alerts were active. A weather tool now refuses a call that names its place only under a common wrong name, such as `city`, `location`, `lat`, `alias` or `icao`, and says which parameters to use. A less common wrong name, such as `station_id`, is still ignored.
- **`save_location` with `city_name`, `location` or `lat` and `lon`.** On a saved alias, such a call answered "Updated Location" and kept the old place. It is now refused and nothing is saved. A place detail such as `state` beside new `notes` is refused too; before, it was dropped and the notes were saved.

## [1.100.15] - 2026-12-23

### Fixed

- **Station rain over several days.** A US station can report several days of rain or snow as one amount. The station record in past weather gave a wrong number of days for such an amount, and counted the days between as missing. It now gives the right number, and says when the amount may include days before your range or comes after its end.

## [1.100.14] - 2026-12-23

### Fixed

- **Recent US past weather.** A busy NOAA station sends about 90 to 130 rows a day, so an answer for a few days could lose the start of the range and not say so. The answer now says which period its rows cover, and how to see the rest. The description of `limit` gives the real maximum for recent US dates, which is 500.

## [1.100.13] - 2026-12-23

### Fixed

- **Heat warnings in Argentina.** On a stormy day SMN's list is longer than the 180 warnings it lets one address read in 10 minutes. The heat warnings are last in that list, so the first answer left out all or most of them. The server now reads some of every kind of warning first. The answer still says how many warnings are missing.

## [1.100.12] - 2026-12-23

### Fixed

- **US wildfires beside a planned burn.** With every wildfire contained, `get_wildfire_info` could say "All fires within radius are 100% contained" while a planned burn was still burning nearby. It could also call a contained wildfire the nearest fire when a burn was nearer. These sentences now speak only for the wildfires in the safety assessment whenever a planned burn is in range.
- **The fire that sets the danger level.** The level can come from a fire that is too far down the list to be shown, and the answer did not say which one. It now gives the name and distance of that fire, and says when the distance is only to the reported starting point.
- **Place of a US fire.** The state, county and city of a fire are now kept on one line, so a line break in the source cannot disturb the layout of the answer. No such case was seen in the live data.

## [1.100.11] - 2026-12-23

### Fixed

- **Philippine warnings.** `get_alerts` could not show any warning for the Philippines. PAGASA, the national weather service, moved its warning files to another of its web addresses, which the server refused, so each answer said that the warnings could not be loaded and that this was not an all-clear. The new address is now accepted, for the folder that holds the warnings only.

## [1.100.10] - 2026-12-23

### Fixed

- **Storm reports with unreadable rows.** The storm reports in `get_historical_weather` left out rows that could not be read, and could then say that there were no reports. The day now says how many rows could not be read. An example is 2019-08-10, where one hail report has commas in its place name.
- **Storm reports before August 2012.** Every report day from 2011-10-01 to 2012-08-06 said that the reports could not be retrieved, because the file then used another name for the tornado column. These days are now read.
- **Storm report files over 5,000 rows.** The text said that the first 5,000 reports had been read, but none is listed for such a file. It now says so. No file seen comes near this limit.

## [1.100.9] - 2026-12-23

### Fixed

- **Saved places.** Asking `save_location` to move a saved place with quoted coordinates, or with only one coordinate, answered "Updated Location" but kept the old place, so later forecasts and alerts were for the wrong one. The call is now an error and changes nothing. The same rule holds beside a `location_query`. An empty string sent as a coordinate is now an error in every `save_location` call, a change of notes only included; leave it out or send `null`.
- **Place names that are not text.** A `city_name` or `location_name` sent as an object, a list or a number was ignored. With a default location set, the answer was for the default place. Every location tool now returns an error.
- **Debug log.** With `LOG_PII=true`, a refused `save_location` wrote the saved name to the log, which the README says never happens. The name is now left out.

## [1.100.8] - 2026-12-22

### Fixed

- **Canadian river stations.** When rows of Environment Canada's station list could not be read, `get_river_conditions` left them out without a word and could say that no station was found. It now says how many rows could not be read. All 2,627 rows were readable when this was checked on 2026-12-22.
- **Canadian reading times.** A reading time with no time zone was read in the server's own zone, and an impossible date such as 30 February was accepted. Such a reading is no longer used.
- **Places outside Germany.** A place known to be in another country, for example Zurich, is no longer sent to the German gauge service.
- **US gauges near the edge of a search.** Two searches close together share one answer, and the second could miss gauges in a strip up to about 1 km wide. A very wide search in Alaska could miss gauges at its east and west edges. Both now cover the whole circle.
- **Year of a past flood crest.** The year came from the server's time zone, so a crest at the turn of the year could show the wrong one. It is now the year at the place you asked for.
- **Action stage of 0.** A gauge with an action stage of 0 no longer shows `Infinity%`.

## [1.100.7] - 2026-12-22

### Fixed

- **European warnings that cannot be read.** When a MeteoAlarm entry held a warning but no identifier, `get_alerts` and `get_weather_summary` left it out without a word and could answer "✅ No active weather alerts". They now say how many entries could not be read, and give no ✅. No live entry lacked an identifier when this was checked in December 2026.
- **Order of warnings.** One warning with an unreadable expiry time could put the whole list out of order, so a warning about to expire could fall below the ten shown. Such a warning now sorts last. This applies to the MeteoAlarm, national and Google lists.
- **Warnings not shown.** The line that counts them gave only the most common severity. It now also names the highest: `…and 5 more warnings, mostly Minor, including 1 Extreme`.
- **Argentina with a small cache.** With `CACHE_MAX_SIZE` below the number of warnings, a long list was never read in full. Warning documents of the national feeds now have a cache of their own, with room for at least 1,000.
- **National warnings with no date in the index.** If such a warning was changed at the same address, the old text stayed for up to 24 hours. It is now read again after 5 minutes. Argentina is the exception: a later read could not correct its mislabelled times.

## [1.100.6] - 2026-12-22

River levels in Great Britain no longer read "no stations found" while the Environment Agency serves a maintenance page.

### Fixed

- **England river gauges.** When the Environment Agency answered with a page that was not data, `get_river_conditions` could say that no monitoring stations were found, for up to 24 hours. It now returns an error, and the next call asks again. This was found by code review, not seen live.
- **Typical range.** When a gauge's typical range comes back in a form that cannot be read, that gauge now says that the range was not checked.

## [1.100.5] - 2026-12-22

A mapped US fire with no type is now assessed as a wildfire, and wildfire dates name the month.

### Fixed

- **Fires with no type.** `get_wildfire_info` left a fire with a mapped outline and no known type out of the Safety Assessment. It is now assessed as a wildfire, unless the incident list gives it a type, and the answer says so when that fire sets the danger level. No live fire lacked a type when this was checked on 2026-12-22.
- **Prescribed-burn labels.** When a mapped outline says prescribed burn and the incident list says wildfire or incident complex, the fire is now assessed, and its `Type` line names both.
- **Count of unknown types.** The count under the headline now has its own line for fires of unknown type.
- **Wildfire dates.** Discovery dates now name the month (`Jul 16, 2026`), as other dates do.

## [1.100.4] - 2026-12-22

Satellite fire searches no longer miss fires across a region's border, and the danger level uses the nearest detection.

### Fixed

- **Satellite fires over a border.** Without a FIRMS key, `get_wildfire_info` chose NASA's regional file from the search point alone. A fire inside the search radius but outside that file was not read, and the answer could say there were none (for example near Mersin, Türkiye). The regional file is now used only when it covers the whole search circle, and otherwise the worldwide file is read.
- **Distance and danger level.** A group of satellite detections was measured to its middle, so the danger level could be one step too low. The distance, the direction, the order and the level now use the nearest detection, and a group of two or more says so in a new `Measured to` line.
- **Groups at the 180° line.** A group with detections on both sides (Fiji, eastern Russia) could be shown thousands of kilometres away. It is now placed correctly.
- **Searches with a FIRMS key.** At high latitudes the request missed a few kilometres at each side of a large search. It now holds the whole circle.

## [1.100.3] - 2026-12-22

US snow and ice totals now cover exactly the time you ask about.

### Fixed

- **US snow and ice totals.** `get_forecast` left out the NWS period already in progress, so up to six hours of a storm were missing, and counted a period at the end of the forecast whole when only part of it was inside. Each period now counts by the part that lies between now and the end of the requested days. Totals can be higher or lower than before, and a storm that is ending keeps its line.

## [1.100.2] - 2026-12-22

Lightning answers no longer say SAFE for ground or time that was not watched.

### Fixed

- **Lightning is watched over the whole search circle.** `get_lightning_activity`, and the lightning section of `get_weather_summary`, could miss strikes in part of the area you asked about and still say SAFE. For Seattle at 50 km, a strike 2.4 km away could go unseen. Every part of the circle is now watched. A place needs more of the 50 feed subscriptions than before, so fewer saved places far apart are watched in advance.
- **A full strike buffer no longer hides behind SAFE.** The server keeps at most 10,000 strikes for all the areas it watches. When it had to remove older ones, the answer still claimed the full time window. It now says that the data is limited, and why.

## [1.100.1] - 2026-12-22

Warnings from Argentina's weather service now start and end at the right time.

### Fixed

- **Argentina's warning times.** Warnings from SMN Argentina started and ended three hours late, so a one-hour storm notice stayed for four hours. `get_alerts`, and the alerts in `get_weather_summary`, now give the right times where a warning shows the fault, and say that the times are corrected. A warning that does not show it keeps its published times.

## [1.100.0] - 2026-12-22

Past weather now says how much snow was on the ground, from 1950, wherever Open-Meteo answers.

### Added

- **Snow on the ground in past weather.** Where Open-Meteo answers, `get_historical_weather` now gives the lowest and highest snow depth over the dates you ask for, and the depth of each day in ranges longer than 31 days. It says "none" when there was no snow and "no value" when the archive does not know, as before 1950. The depth is a model value, not a measurement.

## [1.99.0] - 2026-12-22

Outside the US, an hourly forecast now ends with one line for each day that says how much snow is on the ground, how high up it freezes, and above what height any precipitation falls as snow.

### Added

- **Snow on the ground in the hourly forecast.** Outside the US, and with `source: "openmeteo"`, an hourly forecast now ends with one line for each day that gives the lowest and highest snow depth, in inches or centimetres.
- **The freezing level in the hourly forecast.** The same line gives the height above sea level where it freezes, in feet or metres, and, for the days where the model has it, the height above which any precipitation falls as snow. A day on which the freezing level stays more than 3,000 m (about 10,000 ft) above the ground leaves it out.

## [1.98.0] - 2026-12-22

Outside the US, an hourly forecast now starts at the place's current hour. It says whether the sea-level pressure is falling or rising over the next 24 hours, and which hours have poor visibility.

### Added

- **The pressure trend in the hourly forecast.** Outside the US, and with `source: "openmeteo"`, an hourly forecast now has one line with the sea-level pressure at the start and after 24 hours, and says whether it is falling, rising or shows little change. It needs `days: 2` or more.
- **Poor visibility in the hourly forecast.** On the same forecasts, each hour with visibility below 5 km (3.1 mi) now says how far you can see.

### Fixed

- **The hourly forecast starts at the current hour.** Outside the US, the list started at midnight, so in the evening most of its 24 or 48 rows were hours that had already passed. It now starts at the place's current hour, and the row limit counts from there.
- **A gust of exactly 1.2 times the wind no longer gets its own line.** The rule is "more than 1.2 times", and rounding inside the computer let some exact ties through. This applies to hourly and daily Open-Meteo forecasts, and to the forecast in `get_weather_summary`.
- **One log line for a section that fails late.** Six automatic sections (the Canadian air-quality index and station readings, the German river gauges, the two Singapore sections and the Malaysian forecast) could write two log lines of their own when their source failed just after the time allowed for it. Each now writes at most one, "wait expired"; the source's own failure line can still stand beside it. No answer changes.

## [1.97.1] - 2026-12-22

A date such as `3/4/2026` could be read as 3 April or as March 4. Dates now name the month: `Mar 4, 2026`.

### Changed

- **Dates name the month.** A date such as `3/4/2026` could be read as 3 April or as March 4. It now reads `Mar 4, 2026`, in imperial and in metric output. This covers the hourly forecast headings, past weather, the snowfall and ice period, the air-quality observation time, the Canadian air-quality and forecast issue times, the rip current issue time, saved-location dates and the service status check time. Past-weather headings also follow your 12-hour or 24-hour setting and no longer print seconds, and in a weather summary the air-quality time follows the clock you ask for. On a computer set to a language other than US English, past weather, the air-quality time, saved locations and the status check no longer follow that language, so they use a 12-hour clock unless you set `WEATHER_TIME_FORMAT=24h` or metric units; the other dates still follow it. The discovery date of a wildfire is not changed yet.

## [1.97.0] - 2026-12-21

`get_alerts` now shows the national weather services' own warnings for Qatar, Bahrain and Tanzania, with no API key. Each service publishes in two languages, and a warning can be in force in only one of them, so both are read before the answer says that nothing is in force.

### Added

- **Official warnings for Qatar, Bahrain and Tanzania.** `get_alerts` and the alerts section of `get_weather_summary` now show the national weather services' own warnings for these three countries, with no API key. Every warning in force is listed for the whole country. Each publisher sends English and one other language (Arabic, or Swahili in Tanzania) through separate feeds, and a warning can be in force in only one of them, so both are read: a ✅ needs both, and a feed that could not be read is named. In Bahrain a warning and its translation are one entry. In Qatar and Tanzania each message is listed on its own, so one warning can appear once in each language. A Tanzanian warning whose expiry is not after its issue time is reported as not loaded for 24 hours, never as an all-clear.

## [1.96.4] - 2026-12-21

With `forecast`, `get_air_quality` could begin with an hour or two that had already ended, and the day's peak could be one that was over. It now counts from the current local hour.

### Fixed

- **The air-quality forecast starts at the current hour.** With `forecast`, `get_air_quality` could begin with an hour or two that had already ended, so the day's peak could be one that was over. The periods, the peak and the hours of strong sun now count from the current local hour.

## [1.96.3] - 2026-12-21

Environment and Climate Change Canada moved its documentation, and the licence link under the measured values in `get_current_conditions` led to a missing page. It works again. An incomplete answer from the stations is now refused as well.

### Fixed

- **The licence link under the Canadian station readings works again.** Environment and Climate Change Canada moved its documentation, so the link that `get_current_conditions` printed under the measured values led to a missing page.
- **An incomplete answer no longer passes off a farther Canadian station as the nearest.** If the answer from Environment Canada holds fewer reports than it says, or repeats one, the measured section is left out.

## [1.96.2] - 2026-12-21

On a stormy day the Argentine weather service publishes more warnings than it lets one reader fetch at once, and this server made that worse by asking again. Some warnings then never loaded, however often you asked. Now a second question about 15 minutes later reads the rest, and the answer tells you so.

### Fixed

- **On a stormy day in Argentina, all warnings can now be read.** The Argentine weather service (SMN) lets one address read 180 warnings in 10 minutes, and on 21 December 2026 it had 288 in its list. `get_alerts` stopped at 200, and it kept asking after SMN refused, which made the refusal last longer, so the rest never loaded however often you asked. The server now reads up to 600, stops asking for 11 minutes after a refusal, and tells you: `SMN Argentina limits how many warnings can be read in a short time. Ask again in about 15 minutes to read the rest.` Until then it still counts the warnings that it could not read, and it gives no all-clear.

## [1.96.1] - 2026-12-21

On a calm day the marine answer could say `Ideal for all water activities` while the same answer warned of a high risk of rip currents. That line was chosen from the wave height and nothing else. It now describes the waves and says what it leaves out.

### Changed

- **The marine `Safety:` line now says that it is about waves only.** `get_marine_conditions` chose this line from the wave height alone, but on a calm day it said `Ideal for all water activities` or `Good conditions for most activities`. That could stand in the same answer as a High rip current risk, a strong wind or a storm. For low waves the line now only describes them, for example `Small waves`, and on every report with a wave height it ends with `Judged on wave height only, not on wind, currents, rip currents or storms.` In the list of colours at the end of the report, the green row now reads `Small waves for most vessels` instead of `Safe for most vessels`. The wave heights at which the wording and the colours change are the same as before, and so are the warnings for rough seas.

## [1.96.0] - 2026-12-21

Small waves can hide a dangerous beach. Until now the marine answer judged only the height of the waves, so it could call conditions good on a day when the National Weather Service gave a high risk of rip currents. The Weather Service's own word for each day, and its headline, now stand at the top of the answer where it publishes them.

### Added

- **At some US beaches, `get_marine_conditions` now shows the rip current risk for each day, in the National Weather Service's own words.** The risk can be high when the waves are small. At Miami Beach on 21 December 2026 the waves were 0.6 m, and the answer said `Good conditions for most activities`, which is about the waves only. The answer now has a line above it, `**Rip current risk (NWS Miami, FLZ173):** Monday: High. Tuesday: High.` When the forecast has a headline about rip currents, it is shown word for word; words in it such as "this evening" count from the issue time, which is given below. The risk is for a zone, not for one beach. **Low is not safe, a day not listed is not a low risk, and no line at all is not a low risk.** Many beaches have no line, because their weather office does not publish the word: on 21 December, 13 offices did, and none of them in Hawaii, northern and central California or the Pacific Northwest. A day that the forecast names after a holiday, such as Christmas Day, can be missing. The line is also left out when the forecast is out of date or cannot be fetched. If you get no line at the water's edge, ask again with the name of the town or a point a little inland, because the weather service counts some points on the sand as sea. Check the flags and ask the lifeguards, and use `get_alerts` for statements in force. No key is needed. `get_weather_summary` does not include the line.

## [1.95.0] - 2026-12-21

The marine forecast gave one wave height for a whole day, the highest, with no sign of when it comes. A day that starts at 1 m and ends at 4 m looked the same as a day at 4 m throughout. This release shows the range for each 6 hours of the first three days.

### Added

- **The `get_marine_conditions` forecast now shows how the waves change through the day, not only the day's highest wave.** With `forecast: true`, each of the first three days now lists the lowest and highest wave height for each 6 hours, in the local time of the place. Off Sydney, the forecast for 24 December gave a highest wave of `3.9m (12.7ft)` and no time. The new list shows the waves building from `1.0–1.1m (3.4–3.6ft)` between 6 AM and 11 AM to `3.1–3.9m (10.2–12.7ft)` between 6 PM and 11 PM. Today's list starts at midnight, so it can include hours that have already passed. If any hour in a block is missing, the block reads `not known (hours missing)`, because a range from only some of the hours could read too low. If no block is complete, the day shows its maximum and no list. The ranges are modelled wave height only: they leave out wind, currents, tide and weather, and single waves can be about twice the height shown. They do not tell you when it is safe to go out, and a low range does not mean that the sea is safe. Where the answer comes from NOAA, on the Great Lakes and in some US coastal bays, there is no daily forecast and so no list.

## [1.94.0] - 2026-12-21

For a place in Canada, the daily forecast gave only a weather model's numbers, although Environment Canada writes a forecast in words for hundreds of places. This release shows that forecast below the model's, for the nearest place, with its region and issue time.

### Added

- **Environment Canada's own forecast in `get_forecast`, with no key.** Below the model forecast, a daily forecast now adds an `## Environment Canada forecast` section with the worded forecast that Environment Canada publishes for the nearest city or other named place, for up to 7 days. For Ottawa, one line read `**Tuesday:** Mainly sunny. Wind up to 15 km/h. High minus 3. Wind chill minus 14 in the morning and minus 5 in the afternoon. UV index 1 or low.` The forecast is for a whole region, not for your exact point, and the section names the place, its distance, the region and the issue time. It can differ from the model forecast, which does not change. The server uses only a place within 10 km with a forecast from the last 18 hours; if the nearest one is older, it takes the next. The text stays in English and in metric units whatever your unit settings. The section is not a warning service: use `get_alerts` for warnings. If no place is near enough, if Environment Canada is slow or fails, or if the server cannot confirm that the place is in Canada, the section is left out, which says nothing about the weather. Hourly forecasts and `get_weather_summary` do not include it. Environment Canada marks this data as experimental.

## [1.93.0] - 2026-12-21

A forecast that says "UV 9 on Thursday" leaves out the part you plan around: when. The air quality forecast now gives the hours when the UV index is 3 or higher, the level from which sun protection is recommended, for each day that reaches it.

### Added

- **The `get_air_quality` forecast now tells you when the sun is strong, not only how strong it gets.** With `forecast: true`, each day already showed its highest UV index but not the time of day. A day that reaches UV 3 now has a line under its heading, such as `**UV 3 or higher:** 9 AM through 5 PM`. If the UV drops below 3 and rises again, each stretch is listed: `9 AM through 2 PM, and 4 PM through 5 PM`. If part of the day's UV data is missing, which is common on the last day, the line says that the hours are not known instead of giving a range that could be too short. The hours are forecast model values, and the UV in `get_forecast` comes from another model, so the two can differ. Days that stay below UV 3 have no such line.

## [1.92.0] - 2026-12-21

A storm is remembered for its gusts, and past weather never showed them, although the data was already there. Now you can ask how strong the gusts were in a past storm, anywhere in the world back to 1940, and the answer names the strongest one and when it came.

### Added

- **`get_historical_weather` now shows wind gusts, and names the strongest one in the range.** Past weather used to give only the wind speed: for the storm of 18 February 2022 in London it showed at most 42 mph, while the data held a 70 mph gust. A `**Strongest gust:**` line under the header now gives the highest gust and when it came, over the whole range even when `limit` cuts the rows short. Daily rows show `**Max Wind Gust:**`, and hourly rows show `**Wind Gusts:**` when the gust is more than 1.2 times the wind speed, as in the forecast. These are model values for the grid cell, not measured peaks. Answers from NOAA stations for recent US dates are unchanged and show no gust lines.

## [1.91.17] - 2026-12-21

When NASA's NOAA-20 satellite stopped sending fire detections on 2026-12-21, NASA kept publishing its files on time, just empty. Without a FIRMS key, the wildfire tool read the fresh file time and listed NOAA-20 as checked, so a place could look free of fires on the strength of a satellite that was seeing nothing. The tool now checks whether the satellite has any detection anywhere in the world before counting it.

### Fixed

- **Without a `FIRMS_MAP_KEY` (or with a rejected one), `get_wildfire_info` no longer lists a satellite as checked when NASA's file for it is empty worldwide.** NASA can keep re-saving a satellite's file on time with no detections in it, as it did for NOAA-20 on 2026-12-21. Such a satellite is now left out of the `**Satellites:**` line and named in a note: `NOAA-20: no detections anywhere in NASA's 24-hour file`. When that is true of both satellites, or one is empty and the other stale, the answer is the error saying the FIRMS satellite feeds are not currently updating. An empty file for one region alone, such as Alaska in December, still counts as a quiet region.

## [1.91.16] - 2026-12-21

Alaska's islands west of 180° (Amchitka, Kiska, Attu) sit on the far side of the date line, outside the box the server used for the United States. When `get_wildfire_info` was asked for NIFC data there and could not learn the country, it told the user the point was outside NIFC's coverage. It now answers as it does elsewhere in Alaska.

### Fixed

- **With `source: "nifc"` and no known country, `get_wildfire_info` no longer says that Alaska's islands west of 180° (Amchitka, Kiska, Attu) are outside NIFC coverage.** When the country lookup failed, the answer now says that coverage could not be confirmed and that an empty list is not an all-clear, as it does elsewhere in Alaska. When the lookup answers but names no country (open water near the islands), the answer is now NIFC's own, the ✅ included, as for open water elsewhere in Alaska.

## [1.91.15] - 2026-12-21

BMKG, Indonesia's weather agency, asks that anyone who republishes its warnings credit it with "Sumber: BMKG" ("Source: BMKG"), a link to the source and the date the data was taken. The Indonesian alert answers named the agency but gave neither the link nor the date. They now carry the full credit.

### Changed

- **Indonesian alerts (`get_alerts`, and the alerts section of `get_weather_summary`) now credit BMKG as its terms of use ask:** `Sumber: BMKG`, the agency name, the title and link of BMKG's public warning index, and the UTC date the answer was made. Other countries' credits are unchanged.

## [1.91.14] - 2026-12-20

Mexico's weather service names whole states in each warning but draws only parts of them on its map. A point in a named state but outside the drawing used to get a green check and "warnings elsewhere in Mexico", even when a warning named its own state. Now it gets no green check while a warning is in force, and each warning is listed in one line with the states it names.

### Fixed

- **In Mexico, `get_alerts` and the alerts section of `get_weather_summary` no longer show a ✅ and the word "elsewhere" at a point outside every drawn warning area while a warning is in force.** SMN-CONAGUA names whole states and draws only parts of them (measured: 23 % of city-against-named-state cases inside the drawing). The answer now says no drawn area covers the point and lists each warning in force in one line with its event, severity and states as published.

## [1.91.13] - 2026-12-20

Thailand's weather service sometimes replaces a warning with a new one. The new message names the old one by its Thai name, and the server read only the English name. The old warning then stayed in the answer beside the new one until it expired. Now the old warning ends when the update takes effect.

### Fixed

- **`get_alerts` and `get_weather_summary` no longer show a Thai warning beside the update that replaced it.** In July 2026 a corrected warning stood beside the wrong one for 36 hours, and Phuket, which the correction had taken out, still showed the wrong one. Thailand also sends the warning for the next period early. The current warning then stays until the new one takes effect, so that no place shows an all-clear too soon. From then on only the new warning counts, so a place that it leaves out no longer shows the old one.

## [1.91.12] - 2026-12-20

`get_wildfire_info` measures the distance from your point to the edge of a mapped fire. For a fire with a long straight edge, that distance could come out a little too long. Now it is measured to the true nearest point of the edge.

### Fixed

- **`get_wildfire_info` measures the distance to a mapped fire's outline to its true nearest point.** Before, a long straight edge could give a distance that was too long, by up to about 1.5 km for a 33 km edge at 500 km. A fire just inside the search radius could be left out because of this. A distance can only get shorter, so a fire that was inside the radius stays inside. In our checks with the fire list of 2026-12-20, no distance shown changed: no outline had an edge that long.

## [1.91.11] - 2026-12-20

The server keeps a forecast for an hour or two, so that a repeated question is answered quickly. If local midnight passed in that time, marine, air quality and agricultural forecasts still started with the day before. Now the day that has ended is left out. `get_forecast` already did this.

### Fixed

- **Marine, air quality and agricultural forecasts no longer start with yesterday after local midnight.** This affects `get_marine_conditions`, `get_air_quality` and `get_agricultural_weather`. An answer that covers fewer days than requested says so, for example 4 of the 5 days. A forecast for one day is loaded again. In the agricultural answer the totals count only the days shown, and the season total runs through the day that ended.
- **"Today's Range" no longer shows yesterday's high and low after local midnight.** This affects `get_current_conditions` and `get_weather_summary` where the values come from Open-Meteo. The server now loads the conditions again for the new day.

## [1.91.10] - 2026-12-20

Argentina's weather service sometimes gives different warnings the same identity. The server took them for copies of one warning and showed the text of the first one for all of them. A place under a wind warning could be told about rain. Now each warning is shown with its own text.

### Fixed

- **`get_alerts` shows each Argentine warning with its own text, also when several share one identity.** On 20 December 2026 a rain warning and two wind warnings for Patagonia and the Cordillera had the same identity. Places in the wind area, where gusts could pass 90 km/h, were shown the rain warning and its advice. In `get_weather_summary` the number of warnings could be too low.
- **A warning that Argentina's service lists twice is shown and counted once.** On 19 December this was true of 52 storm warnings.
- **A cancellation or an update that could mean more than one warning ends none of them.** The message does not say which one it means, so the answer can show one warning too many until it expires, but never one too few. This has not been seen yet. It applies to every country that is read from a national warning feed.

## [1.91.9] - 2026-12-20

The Turks and Caicos Islands send their warnings through three feeds: English, Haitian Creole and Spanish. The server read only the English one. A warning can stay in force in one language after the English message has ended, and then the answer could show a ✅. Now the server reads all three feeds.

### Fixed

- **`get_alerts` and `get_weather_summary` no longer miss a Turks and Caicos warning that is in force only in Creole or Spanish.** The publisher's past messages show the fault: on 6 October 2025 a high surf warning stayed in force in Creole for 10 hours after the English one ended, and for those hours the answer would have been a ✅. Now a ✅ needs all three feeds, with no warning in force in any of them. A warning and its translations are shown as one entry: the English text, then one line for each other language, with the full translations at `detail="full"`. A message that does not clearly match another is listed on its own with its language. If one feed cannot be read, the answer names it and shows no ✅.

## [1.91.8] - 2026-12-19

Past weather in Sweden and Switzerland comes with a section of measured station values. The server waits at most 12 seconds for that section. In a rare case it waited longer. Now the limit always holds.

### Fixed

- **The Swedish and Swiss station sections of `get_historical_weather` keep their 12-second limit.** When a station file took a long time to read, the server could ask for one more file after the limit, or show the section late. Now it leaves the section out, and the next call has the file. This needs a slow source and has not been seen in normal use. The values were correct.

## [1.91.7] - 2026-12-19

The air quality report starts with the US index in the US and with the European index elsewhere. Some parts of the US, such as Utqiagvik in Alaska and American Samoa, were missing from its map of the US. They are now in it.

### Fixed

- **`get_air_quality` shows the US AQI first in every part of the US.** It showed the European index first in northern Alaska (Utqiagvik), the western Aleutians, Minnesota's Northwest Angle, the western Hawaiian islands with Midway, the edges of Puerto Rico, the Northern Mariana Islands and American Samoa. The eastern tip of Russia, across the Bering Strait, had the opposite fault and now shows the European index. The forecast uses the same index. The current value of the other index is still in the answer.

## [1.91.6] - 2026-12-19

A forecast that you asked for late in the evening was kept for a few hours. If you asked again after midnight, it still began with the day that had just ended. Now it begins with today.

### Fixed

- **A forecast asked for again after local midnight no longer starts with yesterday.** `get_forecast` keeps an Open-Meteo or MET Norway answer for a few hours, so one loaded at 23:30 still showed the day that had ended at 00:30. Ended days are now left out. If fewer days are left than you asked for, the answer says so. With `days: 1`, where only yesterday would be left, the server asks Open-Meteo again. Forecasts from NOAA are not affected.

### Changed

- **The test of an 8 MB answer through a proxy no longer fails at random, for contributors.** The proxy in the test closed the connection before it had sent everything. The server's own proxy code was not at fault. No weather answer changes.

## [1.91.5] - 2026-12-19

For a place in Canada, a faulty reply from Environment Canada could be read as a complete list of alerts, so the answer could wrongly say that no alert is in force. This release closes that gap.

### Fixed

- **`get_alerts` in Canada no longer takes a faulty reply as a complete list.** Environment Canada's reply could carry an error next to an empty list, or hold fewer alerts than it said. Both were read as the full list, so the answer could be "No active weather alerts" with a ✅. A reply with an error is now an error. A reply with missing alerts now shows the ones that arrived and says that the list is not complete and not an all-clear. `get_weather_summary` does the same. Neither fault has been seen from the live service.

## [1.91.4] - 2026-12-19

The US wildfire search could miss a fire at the edge of a large search in Alaska, and it did not work at all where the search crossed the 180° line in the western Aleutian Islands. Both now work.

### Fixed

- **`get_wildfire_info` no longer misses a US fire in a thin strip at the edge of the search area.** At high latitude with a large radius, the box that the server sent to NIFC left out a strip of the search circle, up to about 4 km wide at a 500 km radius in northern Alaska. A fire in that strip was not listed, and when nothing else was found the answer could be ✅. The server now asks for a box that holds the whole circle. At the default radius there is no strip.
- **`get_wildfire_info` now answers in the western Aleutians.** A search that crossed the 180° line always ended in an error, for example Amchitka at the default radius or Adak at 500 km. The server now searches on both sides of the line and joins the answers, and the distances to fires on the far side are correct. If one side cannot be read, the answer says so and is never an all-clear.
- **Equal `get_wildfire_info` requests at the same time now share one request.** Before, the older answer could stay in use for 30 minutes.

## [1.91.3] - 2026-12-19

A weather service sometimes sends a warning with a wrong expiry time, so that it has already expired when it arrives. In Thailand and the Solomon Islands the server could then say that there were no alerts. It now says that a warning could not be shown. Warnings for the Turks and Caicos Islands now show their full text by default.

### Fixed

- **`get_alerts` no longer hides a new warning in Thailand or the Solomon Islands that was sent with a wrong expiry.** The weather services there have sometimes sent a new warning that had already expired when it was sent, because a date in it was wrong. The server dropped it, so the answer could be "No active weather alerts" until the next warning came, and once that took a day. For 24 hours after the issue time, the answer now counts such a warning as one that could not be loaded and says that this is not an all-clear. The count is for the whole country, so in Thailand a place outside the warning's area gets no ✅ in that time either. Nigeria already worked this way.
- **A Turks and Caicos warning now shows its description by default.** At the default `standard` detail, almost every warning named only the whole territory. The description, which often says which waters or coasts are meant, was shown only at `full`. It is now shown at `standard` too. `get_weather_summary` gives counts only, unless you ask for `detail: "standard"`.

## [1.91.2] - 2026-12-18

MET Norway supplies the forecast when Open-Meteo or NOAA cannot. This release makes that fallback wait as long as MET Norway asks between requests, gives the full credit, and says what MET Norway stores.

### Fixed

- **`get_forecast` no longer asks MET Norway for the same place too often.** MET Norway asks for 3 hours between identical requests outside the Nordic region, and its terms forbid a repeat before the expiry time that it sends with each forecast. The server waited 2 hours, did not read the expiry time, and with `CACHE_ENABLED=false` repeated the request on every call. It now reuses a MET Norway forecast for 3 hours everywhere, or until it expires if that is later (12 hours at most). This is the one exception to `CACHE_ENABLED=false`.
- **A MET Norway forecast carries the whole credit that its licence asks for.** A second line links the CC BY 4.0 licence and says that this server calculated the daily values and converted the units where needed.

### Changed

- **The security page says what MET Norway stores.** When the fallback is used, MET Norway receives the coordinates, rounded to 4 decimal places, and its terms say that it stores them in its logs with the IP address. `SECURITY.md` now says when that happens and how to avoid it.

## [1.91.1] - 2026-12-18

Near some US training ranges and rural areas, `get_wildfire_info` warned of extreme danger for months, because the national fire list still held a small fire that nobody had closed. A warning that never ends teaches people to ignore it. This release stops those old fires from setting the danger level, and still names them.

### Fixed

- **`get_wildfire_info` no longer gives a danger level for an old US fire that nobody closed.** NIFC, the US fire agency, can list a fire for months with no containment figure, and the safety assessment counted it as active. In December 2026 a place in Florida still read "EXTREME DANGER" because of a 17-acre fire from October. A fire with no containment figure that was discovered more than 30 days ago and is under 1,000 acres no longer sets the level. It stays in the list, and the assessment names it, says why it is not counted, and says that it can still be burning. When no other fire sets a level, the answer says "No danger level was set. This is not an all-clear." A larger or newer fire, a fire with a reported figure below 100%, and a fire with no size or date still set the level as before. The 30-day and 1,000-acre limits are this server's own.

## [1.91.0] - 2026-12-18

A daily forecast gave the day's precipitation total but not how it was spread: a short shower and a whole wet day could read the same. Open-Meteo already sent the number of wet hours with every forecast, and it was not shown. This release shows it.

### Added

- **A daily forecast says how many hours of the day are wet.** On the Open-Meteo forecast, and in `get_weather_summary` outside the US, a day with a precipitation amount gets an `**Hours with Precipitation:**` line under it, so 0.30 in falling in 2 hours reads differently from the same amount in 18. The count includes any hour with even a trace, so it is not hours of steady rain. No new request. NOAA-served US forecasts do not show it, because NWS does not publish the count.

## [1.90.0] - 2026-12-17

`get_air_quality` gave the air quality index and its category, but not what was driving it. The answer already held each pollutant's share of the index, but did not show it. It now names the pollutant that sets the index, and leaves the line out rather than guess when any part is missing.

### Added

- **`get_air_quality` names the pollutant that sets the index.** A `**Main pollutant:**` line under the category names it, for example PM2.5 or ozone, on the scale the answer shows, and names every one when two tie. The line is left out when any part of the index is missing, so it never guesses: a city whose dust reading is missing gets no line rather than the wrong pollutant. It also appears in `get_weather_summary`. No new request.

## [1.89.1] - 2026-12-17

During a storm, `get_lightning_activity` reported every strike as negative, 0.0 kA and not cloud-to-ground. The lightning feed sends neither a polarity nor a peak current, and the server had been filling both in as zero. This release prints only what the feed sends, and says plainly when the strike type is not known.

### Fixed

- **`get_lightning_activity` no longer reports values the lightning feed never sends.** The answer printed `Cloud-to-Ground: 0` and `Amplitude: 0.0 kA` for every strike, but the Blitzortung feed sends no polarity or peak current, so those zeros were not measurements. The statistics now say "Strike type: not published by the feed" in place of the two counts, and a strike lists polarity and peak current only when the feed sent them. If some strikes do carry a peak current, the counts cover those strikes and say so, and the cloud-to-ground split (above 20 kA) is labelled as this server's estimate. The safety level, which uses distance and time only, is unchanged. `get_weather_summary` shows the same lightning section.

## [1.89.0] - 2026-12-17

For a point on Canadian waters, `get_alerts` read only Environment Canada's public weather alerts, which do not include marine warnings, so it could print a clean ✅ while a gale warning was in effect on that water. This release reads Environment Canada's marine warnings too and shows them in a section of their own, and the ✅ now says which feed it speaks for.

### Fixed

- **`get_alerts` no longer says that a point on Canadian waters is clear while a marine warning is in effect there.** Before, a Canadian answer read only Environment Canada's public weather alerts, and those do not carry marine warnings. On 17 December 2026 a point in the Strait of Georgia read "No active weather alerts for this area" while gale warnings were in effect on both halves of the strait. The answer now also lists Environment Canada's marine warnings, in a section of their own, for each marine zone whose outline contains the point or lies within 10 km of it. The 10 km limit is this server's own.
    - **The ✅ now says what it covers.** Beside the marine section it is followed by "This covers Environment Canada's public weather alerts. Marine warnings are listed separately below."
    - **Each warning names the part of the zone it covers.** Environment Canada gives a marine warning no start or end time, so the section shows when the zone's page was last updated. Ended warnings are not shown. A zone with no warning says "No marine warning is in effect", with no ✅.
    - **If the marine warnings cannot be read, the answer says so and shows no ✅.** It reads "⚠️ Environment Canada marine warnings could not be read — if this point is on or near Canadian waters, this is not an all-clear." That is not an error result, and the next call asks again.
    - **A point at sea that has no country gets the section too**, when it lies near Canada (41–84° N, 141–52° W). It follows the answer the point already got, with its own credit line. In the Beaufort Sea at 70.50, -135.00, for example, it follows the National Weather Service's answer that the point is outside its alert area.
    - **Places in Canada more than 10 km from every marine zone, such as Calgary, get the same answer as before.** `get_weather_summary` shows the section in its alerts.

### Changed

- **Where Environment Canada's marine warnings were read for a point with no known country, the answer no longer says that nothing else was checked.** A National Weather Service refusal now reads "The National Weather Service answered that this point is outside its alert area. This is not an all-clear." The note under a Google answer reads "The country is unknown. Google's list may be incomplete. This is not an all-clear."
- **Beside a marine section, the lines above it no longer read as if the whole area were clear or uncovered.** An empty National Weather Service answer reads "The National Weather Service returned no alerts for this request." A place Google does not cover reads "Google Weather does not cover this location. This is not an all-clear." Without a key, the not-covered answer reads "Public weather alerts are unavailable for this location."

## [1.88.0] - 2026-12-17

Wildfire answers in the United States could say an area was clear while a large fire burned nearby. Most current US fires have no mapped outline, and the answer read only the fires that had one. This release reads NIFC's list of reported fires too, and shows the ✅ only when both lists were read in full and neither has a fire in range.

### Fixed

- **`get_wildfire_info` no longer says that a US area is clear while a large fire is burning there.** Before, the US answer read only NIFC's list of fires with a mapped outline. Most current fires have no outline, so they were missing. On 17 December 2026 a point in north-central Washington read "No active wildfires found" while the Border 2 fire, 9,108 acres, was 65 km away. The answer now also reads NIFC's list of reported incident locations, which includes fires with no outline.
    - **Fires of 10 acres or more without an outline are listed by name** in a new section, with size, distance, containment and discovery date. The 10-acre limit is this server's own. A planned burn with no outline is not shown.
    - **Smaller fires, and fires with no size yet, are counted in one line** that gives the distance and age of the nearest one. A new fire often has no size yet, so the answer does not call the area clear: it says "This is not an all-clear."
    - **Distances to these fires are to their reported point of origin.** The edge of a large fire can be nearer, and the answer says so.
    - **A named fire without an outline can set the safety level**, under the same rules as a fire with one. Smaller reports never set it.
    - **The ✅ appears only when both lists were read in full and neither has a fire in range.** If the list of incident locations cannot be read, the answer says that fires may be missing and that it is not an all-clear. That is not an error result, and the next call asks again.
- **`get_wildfire_info` no longer calls the fires it lists the nearest when it cannot know that.** When NIFC cut its answer short, the note under the list now says "showing nearest 5 returned". When some listed fires have no location, it says, for example, "showing 25 of 30 returned".

### Changed

- **An incident complex now counts as a wildfire.** A complex is several wildfires managed as one. Before, its type read "Unknown" and it could not set the safety level. Now its type reads "Wildfire (incident complex)", and an uncontained complex sets the level like any other wildfire.

## [1.87.0] - 2026-12-16

Historical weather for places in Switzerland now ends with values measured at MeteoSwiss stations. Before this release, those answers held only values from a weather model, which can differ from what a station near you recorded.

### Added

- **`get_historical_weather` shows measured daily values from MeteoSwiss stations in Switzerland.** Before, an answer for Switzerland held only model values for a grid cell. For a place in Switzerland it now ends with a section from MeteoSwiss, the Swiss weather service: the daily high and low from one station, and precipitation from its own nearest station, back to 1940 where a station has the data. The section names each station, its distance and its elevation. It comes after all the hourly blocks and covers the whole range, even when `limit` cuts the hourly rows. Ranges up to 31 days get one row per day; longer ranges get the totals only. A station is used only within 25 km of the place and within 200 m of its elevation, so a mountain village can have no section. The days are not local calendar days: the high and low cover the 24 hours of the date in UTC, and precipitation covers the 24 hours from 06:00 UTC. Values from the last two months may not be checked yet and can change. A day without a usable value reads `no value`, never 0. Early in each year there is a gap: from 1 January until MeteoSwiss rewrites its history files (18 February in 2026), it publishes no daily values for the year before, so a range in that year has no section. The section is automatic, needs no key and sends no coordinate to MeteoSwiss. It is left out when no station qualifies, or when MeteoSwiss is slow or cannot be reached, so a missing section says nothing about the weather.

## [1.86.0] - 2026-12-16

Five more countries have official warnings without a key: Costa Rica, Ecuador, Panama, Paraguay and Libya. Before this release, `get_alerts` had no warnings for them unless you set up a Google key.

### Added

- **`get_alerts` shows official warnings for Costa Rica, Ecuador, Panama, Paraguay and Libya, with no key.** Before, without a Google key, the answer there was that alerts are not yet available. The warnings now come from each country's own weather service, and the alerts section of `get_weather_summary` has them too. They are listed for the whole country, not matched to your town, because the areas that these services draw can leave out places that the warnings name, or (Libya) have not been checked. A ✅ means that the service has no warning in force anywhere in the country.
    - **The text is shown as published, with no translation.** It is Spanish in Costa Rica, Ecuador, Panama and Paraguay, and Arabic in Libya.
    - **Read the description to see which places are meant.** The area line can be as vague as "Costa Rica", so the description is shown at the default `standard` detail. In Ecuador, read the area line too, because several warnings can carry the same description. `get_weather_summary` gives counts only, unless you ask for `detail: "standard"`.
    - **A Paraguayan warning may not name its place at all.** Sometimes the place is only on the weather service's own map. The warning is still listed, so check with the service whether it covers you.
    - **Thirteen other places were checked and are not included.** Qatar, Bahrain, Tanzania, Egypt, Jordan and Cameroon each publish warnings in two languages, and at times only one of the two had a warning in force. The server reads one language, so it could have said that there was no warning when there was one. For Iran, Mongolia and Angola, the register of official sources lists no feed. The feeds of Guyana and the Dominican Republic can miss a warning or are not the main source. Those of Eswatini and Niue have had no message for weeks.

## [1.85.0] - 2026-12-16

Four more countries have official warnings without a key: Botswana, Belize, Madagascar and Nigeria. Their weather services often name the affected places only in the warning's description, so `get_alerts` shows that description by default there.

### Added

- **`get_alerts` shows official warnings for Botswana, Belize, Madagascar and Nigeria, with no key.** Before, without a Google key, the answer there was that alerts are not yet available. The warnings now come from each country's own weather service, and the alerts section of `get_weather_summary` has them too. They are listed for the whole country, not matched to your town, because the areas that these services draw can leave out places that the warnings name. A ✅ means that the service has no warning in force anywhere in the country.
    - **Read the description to see which places are meant.** The area line can be vague or even wrong: Nigeria's always says "Some states in Nigeria will be affected." So for these four countries the description is shown at the default `standard` detail, not only at `full`. `get_weather_summary` gives counts only, unless you ask for `detail: "standard"`.
    - **A Nigerian warning with impossible dates does not become an all-clear.** Nigeria's service has sometimes sent a new warning that had already expired when it was sent. For 24 hours, the answer now counts such a warning as one that could not be loaded and says that this is not an all-clear.
    - **Pakistan and Vanuatu are not included.** Both publish a feed in the same place, but we could not confirm that it is the complete official source.

## [1.84.1] - 2026-12-16

If you send requests through a proxy (`HTTPS_PROXY`) and run one of the December 2026 security releases of Node, weather requests could fail at random. This release fixes that. It also closes a small gap: two optional sections, in Canada and Germany, accepted a date that does not exist and could then give a reading the wrong age. That part changes no answer while the sources send real dates.

### Added

- **For contributors: `npm run sources:incidents` previews the issue that a weather source problem would get.** `preview` reads the history that `sources:history` keeps and prints each issue to open, update, close or reopen. It can add what a check from a second place found, and it can keep invented issues in a practice file. `replay` makes the small check of one open incident again. Neither command contacts an issue tracker, and no weather answer changes. See "Previewing incident reports" in `CONTRIBUTING.md`.

### Fixed

- **Requests through a proxy work on Node 22.24.0, 24.24.0 and 26.15.0.** With `HTTPS_PROXY` set, requests could fail at random on these versions with `ECONNRESET` or `socket hang up`. These are security releases of Node, with a new check that took the start of a normal secure connection for leftover data. Nothing changes on older versions of Node. Requests that do not use a proxy were not affected.
- **A station reading with a date that does not exist is left out, in Canada and Germany.** If a source sent a date such as 30 February, the server read it as a day in March. `get_current_conditions` in Canada and `get_river_conditions` in Germany could then show the reading with the wrong age. Such a reading is now treated as one with no date. No such reading has been seen.

## [1.84.0] - 2026-12-16

For places in Sweden, `get_historical_weather` gave only figures that a model works out for a grid cell. They can differ from what a thermometer or a rain gauge nearby recorded. This release adds the measured values from Sweden's own weather stations below the model figures.

### Added

- **`get_historical_weather` shows measured daily values from SMHI stations in Sweden.** Before, an answer for Sweden held only model values for a grid cell. For a place in Sweden it now ends with a section from the Swedish Meteorological and Hydrological Institute (SMHI): the daily high and low from one station, and precipitation from its own nearest station, back to 1940 where a station has the data. The section names each station, its distance and its elevation. It comes after all the hourly blocks and covers the whole range, even when `limit` cuts the hourly rows. Ranges up to 31 days get one row per day; longer ranges get the totals only. SMHI's days are not local calendar days: the high and low cover the 24 hours to 18:00 UTC, and precipitation covers the 24 hours from 06:00 UTC. Almost every recent temperature has a dagger (†), SMHI's mark for a value that is suspect or aggregated, such as recent data that is not checked yet. A day without a usable value reads `no value`, never 0. The section is automatic, needs no key and sends no coordinate to SMHI. It is left out when no station within 25 km has enough days, or when SMHI is slow or cannot be reached, so a missing section says nothing about the weather.

## [1.83.0] - 2026-12-16

Singapore publishes official air quality readings every hour, but `get_air_quality` gave only model values there. On haze days the two can differ a lot. This release adds the official readings beside the model.

### Added

- **`get_air_quality` shows Singapore's official air quality readings.** For a place in Singapore, a new section gives the 24-hour PSI, with the National Environment Agency's own word, and the one-hour PM2.5 for each of NEA's five regions. Before, the answer held only model values. Each value says which period it covers. The server does not pick a region for you; the section links NEA's list of towns. The PSI is Singapore's own index, so do not compare it with the US or European AQI in the same answer. The section is automatic, needs no key and sends no coordinate to NEA's data service. It is left out when the readings are more than 2 hours old or cannot be reached, so a missing section says nothing about the air.

### Fixed

- **A Singapore reading with a date that does not exist is refused.** The server would have read 29 February in a common year as 1 March. No such reading has been seen. This also covers the Singapore section of `get_current_conditions`.

## [1.82.10] - 2026-12-15

A small release. When one optional Canadian source stopped answering, every Canadian `get_current_conditions` answer waited about 5 seconds for it. The server now notices and stops waiting. No answer changes while all sources are working.

### Changed

- **Canadian current conditions stay fast when ECCC's station readings stop answering.** The `## Measured nearby (Environment Canada)` section is optional, but while its source hung, every Canadian `get_current_conditions` answer waited about 5 seconds for it. After three failures in a row the server now stops asking for 60 seconds, or for up to 10 minutes when ECCC asks for a longer wait, and then tries once more. The section is absent in that time, as it was before. The cost: after ECCC recovers, the section can stay away for up to a minute more. Alerts and the other Canadian sources are not affected, and no answer changes while ECCC is working.

## [1.82.9] - 2026-12-15

### Added

- **A code of conduct, issue forms and a pull request template.**

### Changed

- **`get_current_conditions` and `get_weather_summary` now say how far away a substitute NOAA station is.** When the nearest station's report is old, has no readable time, or cannot be read, the report shows another station. The note now gives that station's distance. When the nearest station could not be read, there was no note at all; now one names both stations and gives no reason. The station chosen is the same as before.
- **The annotated `src/` map moved from `CLAUDE.md` to `docs/ARCHITECTURE.md`, for contributors.** `CLAUDE.md` keeps a short outline and is about a third smaller, so an AI assistant loads less at the start of each session. `./scripts/check-doc-versions.sh` now reads the map in its new place, and still fails when a `src/` module has no row. No weather answer changes.
- **The README tool table is now one line per tool.** The detail is in `docs/TOOLS.md`.
- **`SECURITY.md` says that only the latest release gets security fixes**, and points to GitHub's private reporting form. It listed every version since 1.0 as supported. The release script no longer adds a row per release.
- **The documentation check also reads the GitHub About text, for contributors.** `./scripts/check-doc-versions.sh` warns when its tool count is not the server's.

## [1.82.8] - 2026-12-15

A small release. `get_current_conditions` sent four requests to Singapore's weather service for places just across the border, even when it already knew that the place was not in Singapore, and then did not use the files. It now skips them. Singapore's service limits how often it can be asked, so fewer wasted requests also leave more room for the answers that need them. The rest of this release is for contributors. No weather answer changes.

### Added

- **`npm run sources:routes` shows which weather products a point would select (for contributors).** It lists, offline, what a route selector (`src/sources/routing.ts`) decides at 13 fixed points, with and without a known country, and how long the selector takes on 1,000 synthetic products. `tests/unit/source-routing-parity.test.ts` checks the area and filter of the ECCC SWOB and NEA products against their sections. The server does not use the selector. No weather answer changes.
- **`npm run sources:add` starts the definition of a new weather source, for contributors.** Give it a JSON file about one candidate. It previews the review files by default, and `--write` puts them in `.claude/scratch/source-candidates/`. A rerun does not replace a file you edited by hand. It refuses a host that is not in the reviewed list, and it never activates a source or changes anything under `src/`. No weather answer changes.

### Changed

- **Current conditions no longer download Singapore's station files for a place that is known to be in another country.** The server asks for NEA's four files only near Singapore, and that area also takes in parts of Johor in Malaysia and the Riau Islands in Indonesia. For a saved or named place in those parts, such as a saved location in the south of Johor Bahru, `get_current_conditions` downloaded the files and then left the section out. It now sends nothing. The answer is the same as before. For raw coordinates nothing changes, because the country is not known until it is looked up.
- **Two keyless garnish sources now read through one shared reader, for contributors.** ECCC station readings and PEGELONLINE river gauges use `src/utils/garnishJsonReader.ts` for the request, the failure text, the log line and the cache. The source definitions now name the adapter family of each product, `garnish-json` or `national-cap`, and `npm run sources:coverage` lists them. `CONTRIBUTING.md` says which new sources of each family need only configuration and which need a design. No weather answer changes.
- **Dependencies** — `jose` 6.2.19 → 6.3.1, which only the `weather-mcp-http` entry uses (Dependabot #151); development-only bumps to `aedes` (#152), and to `@types/node`, `eslint-plugin-import-x` and `typescript-eslint` (#153). No behaviour change.

## [1.82.7] - 2026-12-14

This release closes a way that `get_alerts` could give a false all-clear. If a national warning list put its warnings under an element name the server did not expect, the server read the list as empty and showed "no active alerts". Now it counts each such element as an alert it could not load, and the answer says so. It also adds tools for contributors that check the weather sources; these change no weather answer.

### Added

- **Nine weather products now have one checked definition each, for contributors.** A definition in `src/sources/` names who makes the data, how it reaches the server, the area and limits, the licence and the credit. `npm run sources:validate` checks every definition, and `npm run sources:coverage` lists them by subject and country, with the sources that have no definition yet. Both commands work offline. The server does not read the definitions, so no weather answer changes.
- **`npm run sources:check` tells contributors whether those nine sources still work.** It asks each source one small question through the server's own code, and says whether the server could use the answer. It keeps a fault in the source apart from a rate limit and from a fault in your own network. `--product` repeats one check, and `--format json` gives a report that holds no text from a source. The server does not run it, so no weather answer changes.
- **`npm run sources:history` keeps a history of those checks.** It reads the reports of `sources:check` into one file, says what has been down and since when, and proposes when an incident opens or ends. A failure on most hosts at once is marked as one event, not one incident for each source. It writes no issue and changes no route. No weather answer changes.
- **The nine source checks now run every hour on GitHub Actions, for contributors.** A run checks the products that are due, about every 6 hours, and keeps their history in a public artifact. A manual run can check chosen products, roll back to an earlier history, or start a new one. It publishes nothing and opens no issue. No weather answer changes.

### Fixed

- **`get_alerts` no longer shows "no active alerts" when a national warning list uses an element name the server does not know.** The answer now says how many alerts could not be loaded, and it does not give an all-clear. No feed has been seen doing this.

## [1.82.6] - 2026-12-14

This release corrects a false error that `remove_saved_location` could give after it had removed the location.

### Fixed

- **`remove_saved_location` no longer reports an error after it has removed the location.** The tool read the file again after the change, to count what was left. If the file became unreadable at that moment, the answer was an error that said nothing had changed. The count now comes from what the server saved. The answer reads the same as before. This was seen only in a test.

## [1.82.5] - 2026-12-14

This release makes the marine report check that a NOAA tide or water-level answer is the one it asked for.

### Fixed

- **`get_marine_conditions` now checks what a NOAA tide or water-level answer is for.** An answer of the wrong kind, or a water level for another station, is refused. The report then says that the part could not be retrieved, and the next call asks again. This is a precaution: no such answer has been seen.

## [1.82.4] - 2026-12-14

This release gives a reading more often in the United States, where the nearest NOAA station has none.

### Changed

- **Current conditions now show a nearby station when the nearest one has no readings.** NWS sometimes answers for a station with no temperature, dew point, wind speed or pressure. The report now shows the next station within 25 km that has readings, and a note names both stations and the distance. Lake Tahoe is one such place. A station farther than 25 km is never used for this. If none in range has readings, the report is as before, with its note that points to `source="metar"`.

## [1.82.3] - 2026-12-14

This release corrects the upgrade advice that the server gives. Weather answers look the same as before.

### Fixed

- **The upgrade advice now also fits the container image.** The tip in `check_service_status` and in the start-up log named only the `npx` command, which does not update a container image. Both now also give `docker pull ghcr.io/weather-mcp/weather-mcp:latest`. The upgrade link named a README section that does not exist, and now opens the right one.

## [1.82.2] - 2026-12-14

This release tightens the check on the links that an alert feed supplies. Alerts look the same as before.

### Security

- **The server now refuses a link in an alert feed that holds an escaped slash or backslash (`%2f` or `%5c`).** It fetches such a feed's links only from the publisher's own folder, and an escaped slash could name a file outside it. No feed was seen to send one, and there is no known harm. An alert behind a refused link is reported as one that could not be loaded, never as an all-clear. If only the link to a warning's area is refused, the warning is still listed, for the whole country. If it is the link to the current bulletin for a place in Japan, `get_alerts` returns an error, and `get_weather_summary` marks its alerts section as unavailable.

## [1.82.1] - 2026-12-14

Weather alerts for the Philippines could give an all-clear to a town whose province was under a warning. This release corrects that.

### Fixed

- **A Philippine warning is no longer left out because of the area that PAGASA draws.** `get_alerts` compared your point with the area drawn in each PAGASA warning. PAGASA draws each province as a simple outline, and that outline can leave out towns in a province that the warning names. In an advisory from November 2025, at the highest severity (Extreme), PAGASA named Ilocos Sur, but its capital, Vigan, is outside the drawn area. With only that advisory in force, the answer for Vigan was `✅ No active weather alerts`. The server no longer uses these drawn areas. It now lists every PAGASA warning in force for the whole country, under a note that a warning may not affect your exact location. A ✅ now means that PAGASA has no warning in force anywhere in the Philippines. The cost is a longer list: in a typhoon, a person in Davao also sees the warnings for Luzon, so read the `**Area:**` line of each one. When more than 10 warnings are in force, use `detail="full"` to see more of them. `get_weather_summary` changes in the same way.

## [1.82.0] - 2026-12-13

Forecasts for places in Malaysia now include the official forecast for the district from the Malaysian Meteorological Department, below the model forecast. Until now a Malaysian place had only the model. No key is needed.

### Added

- **The official MET Malaysia district forecast in `get_forecast`, with no key.** For a place in Malaysia the tool gave only a model forecast. Below it, a daily forecast now adds a `## MET Malaysia district forecast` section with the Malaysian Meteorological Department's own forecast for the district, for up to 7 days. Each day has the morning, afternoon and night, with the low and high, for example `| Mon, Dec 14 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |` for Kuching. The server translates the wording from Malay, and shows any wording it does not know in Malay. The forecast is for the whole district, not for your exact point, and the section names the district. It can differ from the model forecast, which does not change. District boundaries are simplified, so a point close to a district line can get the neighbour's forecast. Some newer districts, such as Siburan and Bario, have their own MET Malaysia forecast that the server cannot match to a place; the section then shows the older district and says so. Lojing and some small islands, such as Sipadan, have no section. The source gives no issue time, and the section is not a warning service. If the source is slow, limits requests or fails, or if the server cannot confirm that the place is in Malaysia, the section is left out, which says nothing about the weather. Hourly forecasts and `get_weather_summary` do not include it. The forecast is used under CC BY 4.0, and the boundaries, from the Department of Statistics Malaysia, under its Open Data License.

### Fixed

- **Current conditions in Canada no longer fail when a place lookup gives no country code.** If the last of the three place lookups found a Canadian place but sent an empty country code, `get_current_conditions` returned an error in place of the weather. The station section now looks the country up, as it does for coordinates.

## [1.81.1] - 2026-12-13

Version 1.81.0 did not reach npm or the container registry, because a release check failed. This release delivers it: for a place in Canada, `get_current_conditions` now also shows what a nearby government weather station last measured. The full description is under 1.81.0 below.

### Fixed

- **The release check no longer depends on the time zone data in Node.js.** Alberta moved to one time all year in 2026, and Node.js versions disagree about it. The server takes local times from your own Node.js, so an older version can show winter times in Alberta one hour early. Update Node.js if you see this.

## [1.81.0] - 2026-12-13

For a place in Canada, `get_current_conditions` gave model values, or one airport's report if you asked for it. It now also shows what a nearby government weather station last measured, with no key and nothing to set.

### Added

- **A measured reading from a nearby Canadian weather station in `get_current_conditions`, with no key.** For a place in Canada the tool gave model values, or one airport's report with `source="metar"`. Below either answer it now adds a `## Measured nearby (Environment Canada)` section with the latest hourly report from one Environment and Climate Change Canada station, for example `- **Station:** BANFF CS, 1.2 mi (1.9 km) away, elevation 4,586 ft (1,398 m)` and `- **Temperature:** 20.1°F (-6.6°C)`. It gives the temperature, and the humidity, wind and last hour's precipitation when the station has them, with the time and age of the report. The station is the nearest one within 25 km whose newest report has a usable temperature. A report over 90 minutes old is not shown; an age of up to about 80 minutes is normal. It is one station's reading, not your point's, and it can differ most where the elevation differs. Some of the stations are at airports, so the section can repeat the one that `source="metar"` shows. Precipitation counts melted snow, and `0.0 mm` does not mean it is dry where you are. If no station in range has a usable report, if the data cannot be fetched, or if the server cannot confirm that the place is in Canada, the section is left out, which says nothing about the weather. The main report does not change, and `get_weather_summary` does not include the section. The data is used under the Data Server End-use Licence of Environment and Climate Change Canada.

## [1.80.5] - 2026-12-13

A reading about one hour old was shown as "1 hours ago". This release corrects the wording.

### Fixed

- **A reading about one hour old now says "1 hour ago".** Between 60 and 62 minutes, an age was shown as "1 hours ago". It now reads "1 hour ago". You see this in current conditions, river gauges, marine observations and wildfire detections. The Singapore section now prints "1 hour ago" where it printed "60 minutes ago".

## [1.80.4] - 2026-12-13

When the server had no permission to read your saved locations, it told you to repair a file that had nothing wrong with it. It now names the real cause.

### Fixed

- **A saved-locations file that the server may not read now says so.** When the server had no permission to read `locations.json`, or to open its folder, the error told you to repair the JSON, although the file was fine. It now says that the server does not have permission, and it tells you to check the owner and the permissions of the file and its folder. Any other read failure, such as a directory at that path, now says that the cause is in the log. The file is still never changed.

## [1.80.3] - 2026-12-13

Near United States coasts, `get_marine_conditions` sometimes said that it could not get the current water level, although NOAA had sent it. This release fixes that.

### Fixed

- **`get_marine_conditions` shows the water level when NOAA answers with several days of readings.** For the latest water level, NOAA sometimes sends up to three days of readings instead of one. The server then said that the water level could not be retrieved. It now shows the newest reading.

## [1.80.2] - 2026-12-13

Some weather stations in the United States report in but send no readings. Until now the answer named the station and the time and stopped there, so you could not tell a silent station from a fault in the server.

### Fixed

- **A NOAA station that sends no readings now gets a note.** The National Weather Service sometimes answers for a station with an observation that has no temperature, dew point, wind speed or barometric pressure. `get_current_conditions` and `get_weather_summary` then named the station and the time, and did not say that the readings were missing. They now say so, and they point to `source: "metar"` for an airport report. An observation with even one of the four values has no note.

## [1.80.1] - 2026-12-13

To add this server to Cursor or VS Code, you had to copy a block of JSON into the right file. Now you can click a button. The server itself has not changed.

### Added

- **Install buttons for Cursor, VS Code and VS Code Insiders, in the README and the client setup guide.** A button opens the editor with the settings filled in, and the editor asks you before it installs anything. You still need Node.js 22.7.0 or newer.
- **A `glama.json` file, so that this project's listing on Glama can be claimed and kept up to date.** It changes nothing in the server. The registry guide now has the claim steps, and it no longer explains how to publish on Smithery, whose publishing tools stopped on October 31, 2026.

### Fixed

- **The VS Code steps in the client setup guide work with current versions.** They named a setting that VS Code no longer documents. They now use **MCP: Add Server**, or the configuration files that Copilot reads today.

## [1.80.0] - 2026-12-13

In the Solomon Islands and the Turks and Caicos Islands, `get_alerts` answered "not yet available" unless you had a Google key, although both countries publish their warnings openly. Those warnings now work with no key.

### Added

- **Weather alerts for the Solomon Islands and the Turks and Caicos Islands, with no key.** `get_alerts` and `get_weather_summary` now read the public alert feeds of the Solomon Islands Meteorological Service and of TCI Emergency Alerts. Every warning in force is listed for the whole country, with a note that it may not affect your exact location: each warning comes with a drawn area, but that area can leave out places the warning names, so the server does not use it. A ✅ means that no warning is in force anywhere in the country, and a feed that cannot be read gives an error, not an all-clear. The `**Sender:**` line is left out for the Turks and Caicos, because the feed puts an individual's name there. If you set a Google Weather key, points in these two countries no longer use it.

### Changed

- **The `source` description of `get_current_conditions` no longer says that METAR is the only source of real readings outside the US.** It now says that METAR gives real station readings at airports worldwide. Some places have other measured sources, so "only" was wrong.

## [1.79.2] - 2026-12-12

Running this server in a container, or hosting its HTTP version, meant writing your own Dockerfile. There is now a ready-made image for both. No tool and no weather output changes.

### Added

- **A container image, `ghcr.io/weather-mcp/weather-mcp`.** Run the server with Docker or Podman and no Node.js: `docker run -i --rm -v weather-mcp-data:/home/node/.weather-mcp ghcr.io/weather-mcp/weather-mcp:latest`. The `-i` is required. The volume keeps your saved locations; add `-e ENABLED_TOOLS=all` to get the tool that saves them. The same image runs the remote HTTP server, and `docs/REMOTE_HOSTING.md` has a Compose file for it. It is about 220 MB, for `linux/amd64` and `linux/arm64`, and does not run as root. Each release gets a version tag and `latest`, and is signed so that `gh attestation verify` can show where it was built. Setup, with the notes for Podman and host folders, is in `docs/CLIENT_SETUP.md`.

## [1.79.1] - 2026-12-12

Using this server in Claude Desktop meant installing Node.js and editing a JSON file by hand. Each release now also carries one file that you download and open instead. No tool and no weather output changes.

### Added

- **A Claude Desktop file, `weather-mcp.mcpb`, attached to each release.** On macOS and Windows you can download it from `https://github.com/weather-mcp/weather-mcp/releases/latest/download/weather-mcp.mcpb` and open it, with no Node.js to install and no JSON to edit. It has six optional settings: Units, Tools, and four keys (NCEI, NASA FIRMS, Google Pollen, Google Weather). Anything else needs the JSON route in `docs/CLIENT_SETUP.md`. It is about 8 MB. The file is not signed, and an installed copy is updated by hand with the new file. It has been checked with plain Node.js 22 and 24, and its start-up exchange on 22.7.0. It has not been tried in Claude Desktop itself. The link answers 404 for a few minutes after each release, while the file is built.

## [1.79.0] - 2026-12-12

In Singapore the server had no measured weather beyond one airport. Before sunrise its estimate, which assumes full sun,
could call the heat "Very High" while the official instruments read "Low". This release shows those official readings
below the report.

### Added

- **Measured heat stress, rain, temperature and humidity for Singapore in `get_current_conditions`, with no key.** For a place in Singapore the tool gave model values, or one airport's report with `source="metar"`. Below either answer it now adds a `## Measured in Singapore (NEA)` section with readings from the National Environment Agency's own instruments, for example `- **Heat stress (WBGT):** 78.3°F (25.7°C), NEA level: Low. 15-minute average at Upper Pickering Street, 0.3 mi (0.5 km) away, stamped 6:45 AM (20 minutes ago)`. Each line uses the nearest station within 10 km that has a value, so the lines can name different stations, and a reading over 60 minutes old is not shown. The level word is NEA's own. The heat-stress line already in the report is an estimate that assumes full sun, and it has not changed, so the two can differ a lot when the sun is down, low or behind cloud. Rain is one gauge's total for 5 minutes, so `0.0 mm` does not mean it is dry where you are. If a reading cannot be fetched, its line is left out, and if none can, or the server cannot confirm that the place is in Singapore, the whole section is. A missing line or section says nothing about the heat or the rain. Wind is not included, and `get_weather_summary` does not include the section. The data comes from data.gov.sg under the Singapore Open Data Licence version 1.0.

## [1.78.0] - 2026-12-12

For a place on the Australian coast, `get_marine_conditions` gave modelled waves alone, although Australian agencies publish live readings from their wave buoys. It now also shows what the nearest reporting buoy measured, with the buoy's name, its distance and the age of the reading, and no key.

### Added

- **Measured waves from Australian buoys in `get_marine_conditions`, with no key.** For a place in Australia the tool gave only modelled waves. When a wave buoy within 50 km has a recent reading, the answer now also has a `### Wave buoy (Australia)` part with what that buoy measured, for example `- **Waves:** height 1.1m (3.6ft), peak period 12.1s, from SSE (168°)`. It gives the buoy's name, distance, operator and the age of the reading. A reading over 3 hours old is marked stale, and one over 6 hours old is not shown. It is one buoy's reading, not quality controlled, and the buoy may sit in different water from your point. The data comes from the Australian Ocean Data Network and the Integrated Marine Observing System (IMOS), and Bureau of Meteorology buoys are left out. Many buoys go silent for days, so many places have none to show: on 2026-12-12, 21 of about 78 had reported in the last 6 hours, and Melbourne and Perth had no reading. The part is then left out, which says nothing about the sea. If the feed cannot be reached, the part says so in one line. The first answer near Australia can take a few seconds longer, and waits at most 30 seconds for the buoys. The modelled waves do not change, and `get_weather_summary` does not include the part.

## [1.77.0] - 2026-12-12

For a place in Germany, `get_river_conditions` answered with a computer model alone, although the national waterways administration publishes live gauge readings. It now also shows what nearby gauges on the federal waterways measured, with the age of every reading and no key.

### Added

- **Measured river gauges for Germany in `get_river_conditions`, with no key.** For a place in Germany the tool gave only a modeled river flow. Below that answer it now adds a `## Measured River Gauges (Germany)` section with real readings from gauges on the federal waterways, such as the Rhine, the Elbe and some canals. It shows the nearest gauge with a current reading on up to 3 waterways within 25 km, or up to 6 with `detail: "full"`. Each gauge gives what it publishes of water level, discharge and water temperature, and each reading carries its age, for example `- **Water level:** 2.09 m above gauge zero (observed 1 minute ago)`. A level is not a water depth, and no flood level is given, so a reading is not a flood warning or an all-clear. When the gauge's operator has put a notice on a reading, the notice is shown in place of the value. The data comes from PEGELONLINE, the service of the German waterways administration (WSV), which publishes it unchecked. Many smaller rivers have no gauge there. If the gauges cannot be reached, or the server cannot confirm that the place is in Germany, the section is left out; its absence says nothing about the river. The modeled answer does not change, and `source: "openmeteo"` still gives the model alone.

## [1.76.0] - 2026-12-12

Outside the US, `get_wildfire_info` could tell you where satellites saw heat, but not how ready the land was to burn. For Europe, North Africa and much of the Middle East it now also shows the official European fire danger forecast for today and the next two days, with no key.

### Added

- **A fire danger forecast in `get_wildfire_info` for Europe, North Africa and much of the Middle East, with no key.** The tool showed only fires that satellites had already detected there. Below those detections it now adds a `## Fire Danger Forecast (EFFIS)` section for today and the next two days, for example `- **Sat Dec 12:** High (FWI 22.4)`. The number is the Fire Weather Index from the ECMWF forecast, and the class is EFFIS's own (the European Forest Fire Information System, part of Copernicus). It rates how readily a fire would start and spread in the forecast weather. It does not say whether a fire is burning, so a Low class can stand below a detected fire, and the section says this above the days. Where EFFIS publishes no value for the place, the section says so and adds that this is not a low-danger rating. If EFFIS cannot be reached, the section is left out and the rest of the answer is unchanged; its absence says nothing about the fire danger. US answers from NIFC do not change, and `get_weather_summary` does not include the section.

### Changed

- **Dependencies** — `axios` 1.21 → 1.22, `mqtt` 5.16.1 → 5.17.0 and `jose` 6.2.18 → 6.2.19, which only the `weather-mcp-http` entry uses (Dependabot #144, #146, #147 and #148, combined in #149); development-only bumps to ESLint, `typescript-eslint`, the Vitest coverage plugin and `@types/node`. No behaviour change.

## [1.75.1] - 2026-12-11

`get_alerts` could show a green all-clear in two cases where the server had not checked enough to say so. Both now say what was not checked, or give an error.

### Changed

- **Internal: two lightning outage tests now prove their own setup.** One never checked that its first subscription had failed. In the other, the retry failed through a second scripted error, so no test used the shared fake's rule that the last error repeats. Each now fails if its setup stops working. No change to the published server code.

### Fixed

- **A damaged national alert list holding only expired alerts no longer gives an all-clear.** This covers the national feeds of Indonesia, Mexico, Colombia, Saudi Arabia, New Zealand, Brazil, Argentina and Thailand. If a feed's list lost its title or link and held only expired alerts, `get_alerts` and `get_weather_summary` showed a ✅ "no active weather alerts". The same damaged list with no alerts at all was already refused. Both now give the error that the feed's alert list has an unexpected shape. A damaged list with an alert in force still shows that alert. No feed has been seen doing this; the fix is a safeguard.
- **With a Google key, a point whose country could not be found no longer gets Google's all-clear.** If the country lookup failed, or found no country, the server could not ask the national alert services, and Google answered instead. A quiet Google answer showed a ✅, although a national service such as Thailand's, Germany's or Japan's was not asked. The answer now shows no ✅ and says that the national services were not checked and that this is not an all-clear. An answer with alerts carries the same note. A point whose country is known is not affected.

## [1.75.0] - 2026-12-11

Thailand had no weather alerts here unless you had a Google key, although its weather service publishes them openly. Those alerts now work with no key. This release also makes two sources harder to upset: one bad alert in a national feed, or one bad field in a NOAA station reading, no longer spoils the rest of the answer.

### Added

- **Weather alerts for Thailand, with no key.** `get_alerts` and `get_weather_summary` answered "not yet available" for a point in Thailand unless you had a Google key. They now read the Thai Meteorological Department's (TMD) public alert feed. A warning is shown only when its own area contains your point, in TMD's English text as published, and every response cites TMD. With a Google key set, points in Thailand no longer go to Google.

### Changed

- **Internal: 25 test files share one set of fake country lookups.** Each had its own copy of the fake Nominatim service, four behaviours written 28 times; they now import `tests/helpers/nominatimFakes.ts`. No change to the published server code.

### Fixed

- **A national alert feed that corrects a link no longer gets an answer from the old document.** The server keeps each alert document from the national feeds (India, the Philippines, Indonesia, Mexico, Brazil, Argentina, Colombia, Saudi Arabia and New Zealand) for up to 24 hours. If a feed corrected an alert's link and left its identifier and time unchanged, the server kept using the document from the old link, so an expired copy could hide a live warning. A document, or a linked area polygon, is now reused only for the link it came from. A corrected link that cannot be loaded is counted as not loaded. No feed has been seen doing this; the fix is a safeguard.
- **A national alert answer no longer says the whole list failed when only one alert did.** This covers the same nine national feeds. If some alerts were read, none was still in force, and another could not be loaded, `get_alerts` and `get_weather_summary` said the alert list could not be loaded. They now say that no alert is in force among those that could be read, and that this is not a full all-clear. The number of unreadable alerts was always shown, and no all-clear was ever given.
- **One bad field in a NOAA station observation no longer fails the whole answer.** If a measurement came with a unit or a value of the wrong type, `get_current_conditions`, `get_weather_summary` and `get_historical_weather` failed. That field is now left out and the rest is shown. The server does not guess a missing unit, because a wrong guess would print a wrong number. An observation with no readable time used to print `Invalid Date (NaN days ago)`. The server now looks for a dated reading first, at the same station and then at the next ones. If there is none, it shows the reading and says that its age is unknown. NOAA has not been seen sending either; the fix is a safeguard.

## [1.74.40] - 2026-12-10

No tool answer changes in this release. Fifty-three of the project's test files read a tool's answer through one small shared helper, and nothing tested that helper itself. A mistake in how it joins an answer's parts would have gone unnoticed.

### Changed

- **Internal: the shared `textOf` test helper now has its own test.** It pins the newline between text blocks and the empty line a block with no text leaves. The helper's 53 users pass one block each, so none of them could catch a change to either rule. No tool answer changes.

## [1.74.39] - 2026-12-10

No tool answer changes in this release. The script that fills the `examples/` pages with real server output could have garbled a page, or cut part of it away, if an answer held certain characters. No published page was affected.

### Changed

- **Internal: the script that captures the examples now writes captured text exactly as the server returned it.** A dollar sequence or a marker comment in an answer could have damaged the example file. A file with missing, repeated or misplaced markers is now reported and left unchanged, and the writer has tests. No change to the published server code.

## [1.74.38] - 2026-12-10

No tool answer changes in this release. The test that checks how alert titles render would have failed on a correct answer if an agency's own text held a line of dashes, because it read quoted text as page structure.

### Changed

- **Internal: the alert title-rule test no longer reads a `---` line inside quoted agency text as a heading.** It also fails now on a code block that never closes. It shares one fence reader with the alert text containment test. No change to the published server code.

## [1.74.37] - 2026-12-10

No tool answer changes in this release. The aviation and ACIS service tests ran the same checks of the same shared code once per method, so 79 rows repeated what another row already checked.

### Changed

- **Internal: the aviation and ACIS service tests no longer repeat the same check for every method.** 79 copied test rows are gone. Shared checks run in full on one method, or on SIGMET and one G-AIRMET hour for the hazard feeds, and every other method or feed keeps at least one row of its own. No change to the published server code.

## [1.74.36] - 2026-12-10

No tool answer changes in this release. Twelve lightning test files each carried their own copy of the same fake MQTT client, in six slightly different versions, so a change to the client's contract had to be made twelve times.

### Changed

- **Internal: the lightning tests share one fake MQTT client.** 12 test files used their own copy; they now import `tests/helpers/fakeMqttClient.ts`. `mqtt-optional.test.ts` keeps its own. No change to the published server code.

## [1.74.35] - 2026-12-10

No tool answer changes in this release. The project's live check on the modelled tide times could stay green if Open-Meteo moved the meaning of its hourly time stamps by half an hour, and it skipped the first two hours of the tide list it was meant to check. A shift like that would make every printed tide window half an hour wrong.

### Changed

- **Internal: the modelled tide live checks now see a half-hour change in what Open-Meteo's hourly time stamp means.** At La Jolla the check now also requires the median gap between the official tide and the modelled peak to stay between 15 and 45 minutes. At Honolulu it checks every window the tide list shows from now, where it used to skip the first two hours. Both read the window bounds from the same code that prints them. No tool answer changes.

## [1.74.34] - 2026-12-10

The G-AIRMET part of `get_aviation_weather` could say that no snapshot was valid yet, read the next one, and then call it "the current snapshot" when a forecast pull came back empty. A forecast-cycle change with no current snapshot had the same words. The guide pages also said that every G-AIRMET answer with no current snapshot calls the feed not current, which is false when the next snapshot is near.

### Fixed

- **The G-AIRMET part no longer says "current snapshot" when it read the next snapshot.** The empty-pull and cycle-change lines now say the part may be missing advisories, and the empty-pull line no longer claims that exactly one pull was empty. Both keep their not-an-all-clear text. The guide pages now describe the next-snapshot answer and both not-current forms as the tool writes them.

## [1.74.33] - 2026-12-10

An internal release with no visible change to any tool answer. MET Norway is the forecast fallback, and its error handling now follows the same rules as the other keyless services.

### Changed

- **Internal: MET Norway names an unreachable network or host as a connection failure.** Before, these two failures fell through to its "unknown error" text. No tool answer shows this text: when MET Norway also fails, the forecast reports the primary provider's error, as before. Every other failure keeps its text. (`src/services/metno.ts`)

## [1.74.32] - 2026-12-10

Recent US history comes from NOAA's station observations. If NOAA's list held one empty observation, the whole answer failed with a programming error; if one had no readable time, the answer showed an "Invalid Date" heading. The bad list was also cached, so the same answer came back for up to an hour. Unreadable observations are now skipped, and the answer says how many.

### Fixed

- **A NOAA historical observation that cannot be read no longer breaks the `get_historical_weather` answer.** An empty observation, or one with no readable time, is now skipped. The observation count covers the readable ones, and one line says how many could not be read. When no observation can be read, the answer is the usual "No historical observations found" text, not an error. A list with such an observation is not cached, so the next call asks NOAA again. No such observation has been seen live, so this change is defensive. (`src/utils/observationCore.ts`, `src/services/noaa.ts`, `src/handlers/historicalWeatherHandler.ts`)

## [1.74.31] - 2026-12-10

A national alert feed could list one alert identifier twice, each time with a different document link. The server read only the first link. If that first document had expired, the place could read as having no alerts while the second document was live and never read. The second link is now counted as an alert that could not be loaded, so the answer says it is not an all-clear.

### Fixed

- **A national alert feed that lists one alert twice with two different links now counts the second as an alert that could not be loaded.** This applies to the national CAP feeds of India, Indonesia, Mexico, Brazil, Argentina, Colombia, Saudi Arabia, New Zealand and the Philippines. Before, the second entry was skipped without a trace. If the first link was an expired alert, the point could then read as an all-clear. A repeat with the same link is still a plain duplicate and is not counted. No live feed has repeated an identifier this way (checked 2026-12-10), so this change is defensive. (`src/utils/capParse.ts`)

## [1.74.30] - 2026-12-09

NOAA's ENSO discussion page can carry an invisible byte-order mark in two forms: as the raw character or as an HTML entity. The seasonal forecast removed the entity but showed the raw character as a stray space, so one character rendered two ways. Both forms are now removed.

### Fixed

- **An invisible byte-order mark in NOAA's ENSO synopsis no longer shows as a space.** The seasonal forecast's ENSO line now removes the character whether the page writes it directly or as an HTML entity, so the two forms read the same.

## [1.74.29] - 2026-12-09

An internal release with no change to the published server. Most of the test suite now reads a tool's answer through one shared helper, instead of a copy in each test file.

### Changed

- **Internal: the test suite shares one helper for reading a tool result's text.** 53 test files used their own copy; they now import `tests/helpers/toolResult.ts`. Files with a different body keep their copy. No change to the published server code.

## [1.74.28] - 2026-12-09

An internal release with no change to any message the server writes. Twelve services now share one piece of code that turns a failed request into its fixed error text.

### Changed

- **Internal: twelve services share one fixed-text request-failure mapper.** Caller-facing messages, error classes, and log event names stay the same. Opt-in diagnostic stacks reflect the shared mapper location.

## [1.74.27] - 2026-12-09

At some points, `get_air_quality` showed the current reading on one air-quality scale and the forecast on another, and gave no reason. A reader could see "Fair" now and "Moderate" later on two different scales. The forecast now says why.

### Changed

- **`get_air_quality`: the forecast now says why its scale differs from the current reading.** At some European points the current reading is on the European AQI while the hourly forecast is on the US AQI, or the other way round. This happens because one of the two had no data on its own scale. Each line already named its scale, but nothing said why the two differed. One line under the forecast heading now says which part fell back. When the two scales agree, the output is unchanged. (`src/handlers/airQualityHandler.ts`)

## [1.74.26] - 2026-12-09

An internal release with no change to the published server code. Two live tests now check every upstream source before they report.

### Changed

- **Internal: the CPC outlook and FIRMS freshness live tests check every source before they report.** When one source did not answer, these tests stopped there and reported the run as unverified, so the sources after it were not checked. Each source is now checked on its own: a source that answers is still asserted, and the test then names every source it could not reach. A CPC layer that answers with no issue date still fails the test, as before. No change to the published server code.

## [1.74.25] - 2026-12-09

When NOAA answered a station's observation request with no list of observations, the server kept that empty answer, for 15 minutes or, for an old date range, until it restarted. A station that recovered was not read again in that time. That answer is now used once and not kept.

### Fixed

- **`get_current_conditions` and `get_historical_weather`: a malformed NOAA observation list is no longer kept in the cache.** When NOAA answered with no list of observations, that answer was kept for 15 minutes, so a station that recovered was not read again until it expired. For a date range that ended more than 7 days ago, it was kept until the server restarted. Such an answer is now used once and not kept, so the next call asks NOAA again. Output for a normal answer is unchanged. (`src/services/noaa.ts`)

## [1.74.24] - 2026-12-09

Many European weather services publish "no warning" entries, and `get_alerts` counted them as active warnings: Denmark showed dozens of warnings on a quiet day. These entries are now left out of the count and the list, and one line says how many there were and who published them.

### Changed

- **`get_alerts`: MeteoAlarm countries no longer count "no warning" entries as warnings.** This changes existing answers for about a dozen European countries. Many national services publish entries at MeteoAlarm's green level, which means no warning, and some publish all-clear entries, which mean a warning is over. The server counted and listed these as active warnings. On 2026-12-09 Denmark's whole feed was such entries (89), Serbia's listed 279 against 26 real warnings, and Hungary's 98 against 4. These entries are no longer listed or counted, in `get_alerts` or in the alerts section of `get_weather_summary`. One line under the verdict says how many there were and that the publisher marks them as no warning or as over. A country with only such entries now reads "No active weather alerts" with that line. The server reads the publisher's own level and response type, never the warning text. A yellow, orange or red warning still counts, whatever else it carries, and so does an entry with no level. Countries with no such entries, such as Austria and Germany, get the same answer as before. (`src/services/meteoalarm.ts`, `src/handlers/alertsHandler.ts`)

### Fixed

- **`get_alerts`: a MeteoAlarm feed with an unusual warning-level field no longer fails as a whole.** An entry whose awareness level was not text stopped the whole country's feed from being read. That entry is now counted as a warning without a colour, and the rest of the feed reads as usual. (`src/services/meteoalarm.ts`)

## [1.74.23] - 2026-12-09

Some national alert feeds list one warning twice. The server merged the two listings and kept the first one's details, so if the two disagreed, an expired listing could hide one still in force. Listings now merge only when they agree. A national warning whose area could not be loaded also keeps its note on later reads.

### Fixed

- **`get_alerts`: a national alert feed that lists one warning twice can no longer hide it with the other listing.** The national CAP feeds (India, the Philippines, Indonesia, Mexico, Brazil, Argentina, Colombia, Saudi Arabia, New Zealand) merged two copies of one warning into one, keeping the first copy's expiry, cancellation and all-clear fields. If the two copies disagreed, an expired first copy could hide a second copy still in force, a second cancellation lost the warnings it named, and an all-clear copy could hide a live one. Copies of one warning (same CAP sender, identifier and sent time) now merge only when they also agree on when they expire, what they update or cancel, when they start and whether they are an all-clear, as MeteoAlarm copies already do. Copies that disagree are each judged on their own, so such a warning can show twice, but is never lost. This is a safeguard: no live feed has been seen to list disagreeing copies, and feeds whose copies agree, such as Argentina's, get the same answer as before. An expired copy's areas are also no longer added to the live copy's area list. (`src/utils/capActiveFilter.ts`, `src/services/nationalCap.ts`)
- **`get_alerts`: a national alert whose area could not be loaded keeps its note on a later read.** A warning that came back into force after the feed was last read, such as one an expired update had replaced, showed with no area and without the sentence saying its area geometry could not be loaded. That sentence now appears whenever a linked area is missing. (`src/services/nationalCap.ts`)

## [1.74.22] - 2026-12-09

`get_marine_conditions` lists modelled highs and lows as hour windows. The answer did not say how far an official high or low can fall outside its window, and the tool reference quoted an older figure that was too optimistic. The answer now states the limit, and the tool reference gives a new measurement.

### Changed

- **`get_marine_conditions`: the modelled tide list says how far the official time can fall outside its window.** The modelled tide section now says that on open coasts the official high or low can fall up to about two hours outside its hour window. The tool reference replaces an older figure, which said the official time fell inside the window or within about 15 minutes of it, with a measurement from 2026-12-09: at ten open-coast stations, 394 of 534 official highs and lows fell inside their window, 529 within an hour of it, and the farthest 102 minutes outside. The window itself, the heights and the rest of the section are unchanged.

## [1.74.21] - 2026-12-09

An internal release with no change to the published server code: the coverage target is now checked.

### Changed

- **Internal: the critical modules have a coverage floor that CI checks.** The cache, input validation, unit conversion and error modules each have a per-file coverage floor at their current figure, and CI fails if one drops below it. The coverage run also works again: three image tests used to time out under it. The developer guide no longer claims 100 % coverage or quotes test-file counts that went out of date. Nothing a user sees changes.

## [1.74.20] - 2026-12-09

`get_air_quality` reports each point on one main air quality scale: the US AQI in the United States, the European AQI elsewhere. When that scale had no value at a point, the report had no main index. The other scale's value was shown only on a secondary line, and the forecast said there was no data. The report now shows the other scale as the main index and says which scale was missing.

### Fixed

- **`get_air_quality`: a point with no value on its own AQI scale shows the other scale.** At a point that uses the European EAQI (Europe, Canada and the rest of the world outside the US), a missing European value left the report with no primary index: the US value showed only on the secondary line, and the forecast read `No AQI forecast data available`. The report now shows the US AQI as the primary index, with its own US category and a one-line note that the European AQI was not available, and the forecast uses the US series when the European one is empty. The scale is chosen once for the whole forecast, so a day's peak never mixes the two scales. At a US point whose US value is missing, the European block already showed; it now carries the same note and no longer repeats the European value on a second line. A point with both values reads exactly as before. A sweep of 40 points on 2026-12-09 found no missing current value; the fix is a safeguard.

## [1.74.19] - 2026-12-09

A dropped connection to the Environment Agency, while checking river levels in Great Britain, was reported as an unknown error. That reads like a bug in the server rather than a network problem. It now reads as a connection failure, the same message a refused connection already gave. This release also changes the project's live test suite: a check that cannot reach its upstream now reports itself as skipped, with the reason, instead of passing.

### Fixed

- **`get_river_conditions` in Great Britain reports a lost connection to the Environment Agency as a connection failure.** When the connection was reset, the DNS lookup failed or the network was unreachable, the error read `Unknown error occurred while contacting the Environment Agency flood-monitoring API`, which looks like a fault in the server. It now reads `Unable to connect to the Environment Agency flood-monitoring API`, the message a refused connection or an unknown host already gave. Timeouts, rate limits and server errors read as before.

## [1.74.18] - 2026-12-09

The National Weather Service sometimes leaves a value out of a forecast or an observation. Several NOAA answers assumed every value was there: a missing value could turn the whole answer into an error, and a missing forecast elevation showed as `0ft`. Those answers now leave out the one missing line and show the rest.

### Fixed

- **NOAA answers no longer fail, or show a made-up elevation, when the National Weather Service leaves a value out.** When the NWS forecast for a point had no elevation, `get_forecast` returned an error, and when the elevation had no value, the header read `**Elevation:** 0ft`. The `**Elevation:**` line is now left out and the rest of the NOAA forecast shows, daily and hourly. When a station observation left out its temperature, dew point, wind speed or humidity, `get_current_conditions` and `get_historical_weather` returned an error. That line is now left out, as it already was when NWS sent the field with no value, and the other lines show. The current conditions and forecast sections of `get_weather_summary` get the same fix. When a station's latest observation is empty, `get_current_conditions` reads the station's recent observations instead. That list was kept for 1 hour and is now kept for 15 minutes, the same as the latest observation. Answers in which NWS sends all of these values are unchanged.

## [1.74.17] - 2026-12-09

Some text reached answers with invisible characters in it. A saved-location alias edited by hand could hold one, and so could a few upstream fields. Such a character could reverse the rest of a line, hide itself, or break the line in two. Errors now show these characters as visible escapes, and storm-report, SNOTEL and ENSO text no longer passes them through.

### Fixed

- **Saved-location errors show a control, zero-width or bidirectional character in a stored alias as a visible escape.** The saved-locations file can be edited by hand, so an alias in it can hold such a character, for example U+202E RIGHT-TO-LEFT OVERRIDE or a line break. When `get_saved_location`, `remove_saved_location` or a weather tool's `location_name` names an alias that is not saved, the error lists the saved aliases. It printed each alias as stored, so a U+202E reversed the rest of the line in the client and a line break started a new line. These characters now show as escapes, such as `\u202e` or `\n`. The same applies to the alias named in the errors that say a saved location cannot be shown, has an invalid coordinate, or cannot be used because its entry is not an object. In these errors, an alias longer than 64 characters, which only a hand edit can make, is shortened and ends with `…`. Aliases that hold none of these characters show as before.
- **Storm reports, SNOTEL station names and the ENSO synopsis no longer pass zero-width and bidirectional characters through.** The place, county, state and comments of a storm report in `get_historical_weather`, and the SNOTEL station name in `get_current_conditions`, already showed a control character as a space. Zero-width and bidirectional characters, such as U+200B ZERO WIDTH SPACE and U+202E RIGHT-TO-LEFT OVERRIDE, now also show as a space. The ENSO synopsis on `get_forecast` with `granularity="seasonal"` already removed control characters, and now removes these characters too. Text that holds none of them shows as before.

## [1.74.16] - 2026-12-09

Some European national weather services list the same warning more than once in their MeteoAlarm feed. `get_alerts` counted and showed every copy, so the headline overstated how many warnings were in force, and copies could push a different warning out of the ten shown at the standard detail level. Each warning is now counted and shown once.

### Fixed

- **`get_alerts`: a MeteoAlarm warning that a country feed lists twice is counted and shown once.** On 2026-12-09 the Danish feed listed 35 of its warnings twice. At Copenhagen the headline read `81 active warnings for Denmark` where the feed held 64, and two of the ten warnings shown at the standard detail level were copies. The answer now reads `64 active warnings for Denmark`, and the copies no longer take display slots. The `detail="summary"` counts and the alerts section of `get_weather_summary` count the same way. Two entries are copies only when they carry the same CAP sender, identifier and sent time and also agree on when they expire and which earlier warnings they update or cancel. Entries that disagree on any of these stay separate, so a copy that has expired can never hide one that is still in force. An entry that lacks the sender, identifier or sent time is never merged. The merged warning lists the areas of both copies. Countries whose feed lists no copies get the same answer as before.

## [1.74.15] - 2026-12-08

With `include_normals`, the climate normals section ends with a short footer: the period the normals cover, their source and, for station normals, the station used. Each of these lines ended with a single line break, so a client that renders Markdown ran them together into one line. They now show as separate lines, with the same text. Separately, when a caller stopped waiting for the climate normals table because its time ran out, the server logged an error at once, even when the table later arrived. It now logs one information line for the caller, and the error line comes only from a fetch that actually failed.

### Fixed

- **The climate normals footer shows one line per item.** On `get_forecast` and `get_current_conditions` with `include_normals`, the period line (`*Climate normals based on 1991-2020 data*`), the source line (`*Source: NCEI 1991-2020 station normals via RCC ACIS*`, `*Source: NCEI 1981-2010 station normals*` or `*Source: Open-Meteo*`) and the `**Normals station:**` line are now separate paragraphs. Before, a Markdown client showed them as one run-on line. The text of each line is unchanged, and the lines that follow the section, such as the records line, start their own paragraph as before.
- **The rejected-token note under the normals is its own line.** When `NCEI_API_TOKEN` is rejected and the normals come from another source, the note `*Note: NCEI_API_TOKEN was rejected; these are RCC ACIS station normals.*` (or `Open-Meteo normals`) now starts a new paragraph. Before, it joined the last footer line. The note's text is unchanged.
- **A caller that stops waiting for the climate normals table no longer logs an error.** When a caller's time ran out before the shared normals table was ready, the server wrote `Failed to compute climate normals table` at once, and wrote it again if the fetch then failed. It wrote the line even when the fetch then succeeded. The caller now writes one information line, `Climate normals caller's time budget ran out before the table was ready`, with its coordinates at 2 decimal places and no error text. The fetch logs its own failure once, as before, and a fetch that succeeds logs no error. A caller whose time was already spent writes the same information line and starts no request. The caller still gets the same timeout answer.

## [1.74.14] - 2026-12-08

Some text that reaches an answer can hold invisible characters that change how the text around them displays. The server already replaced or escaped the control, zero-width and bidirectional characters it knows of, but its list left out U+061C ARABIC LETTER MARK, a bidirectional mark like the left-to-right and right-to-left marks it already covered. That character is now treated like those marks everywhere the list is used. Answers whose text holds no U+061C are unchanged.

### Fixed

- **U+061C ARABIC LETTER MARK is treated like the other bidirectional marks.** In single-line fields from upstream sources that use the shared class, such as an alert's event name or sender, the character is now replaced by a space. In the life-threatening alert banner, a U+061C in the event or sender name is now replaced by a space, as the other marks already were. When an error message repeats a value the caller sent, a U+061C in it is now shown as the escape `\u061c`, so it can be seen.

### Changed

- **A saved-location alias that holds U+061C.** `save_location` now refuses such an alias with `alias must not contain control, zero-width or bidirectional characters`, the message it already gives for the other bidirectional marks. An alias already in the saved-locations file is kept: it still resolves, lists and can be removed. `list_saved_locations` and `get_saved_location` now show it outside a code span, with the mark shown as a space, and its usage examples write the mark as `\u061c`, so the alias can be copied into a call.

## [1.74.13] - 2026-12-08

`get_current_conditions` with `include_fire_weather` computes a Fosberg fire weather index from the model's current temperature, humidity and wind on the Open-Meteo path, which serves points outside the US by default. When one of those values was missing, the fire weather section showed only `Fire weather inputs unavailable for this location.` and dropped the vapour-pressure deficit and topsoil moisture lines, which need none of them. The section now says that the index is unavailable and still shows those lines. Answers where the index can be computed are unchanged.

### Fixed

- **`get_current_conditions`: the dryness lines stay when the Fosberg index cannot be computed.** On the Open-Meteo path, when the model's current temperature, humidity or sustained wind is missing or unusable, the fire weather section reads `Fosberg fire weather index unavailable — the model's current temperature, humidity or wind is missing or unusable at this location.`, then shows the vapour-pressure deficit and topsoil moisture lines and the note that the section is derived by this server. With no dryness value either, the section shows the one line `Fire weather inputs unavailable for this location.`, as before. In both cases the US Drought Monitor line still ends the section when the point is in a US county, and the answer is not an error result. The NOAA and METAR fire weather sections are unchanged.

## [1.74.12] - 2026-12-08

When the National Weather Service refused a request, the answer repeated the service's own wording for the refusal. That wording is text this server did not write, and it could replace the server's explanation. NOAA refusals now show this server's own fixed text. Separately, a section of `get_weather_summary` that could not be fetched ended with a short internal message, such as `Rate limit exceeded for NOAA`, where the same error in the tool itself shows a text written for the reader. The summary line now shows that text. Answers that succeed are unchanged.

### Fixed

- **A NOAA refusal shows this server's own text, not the National Weather Service's.** When NOAA answers a request with 404, the answer reads `Location not found` and the sentence that the location may be outside NOAA's coverage area (US only). When NOAA answers with any other 4xx except a rate limit, the answer reads `Invalid request`. These are the texts the server already showed when NOAA sent no detail. The National Weather Service's own detail is written to the log only when `LOG_PII=true`. The same text reaches `get_river_conditions` when the National Water Prediction Service refuses a gauge request. NWS's out-of-bounds answer for an alerts point is still recognised and still gives the not-covered answer.
- **A failed `get_weather_summary` section ends with the text the tool itself shows for that error.** For a service error, the line `Could not retrieve <section> data for this location:` now ends with the same text the standalone tool shows, without its `API Error:` prefix and help links. For example, a NOAA rate limit reads `Rate limit exceeded. Please retry in a few seconds.`, not `Rate limit exceeded for NOAA`. The text for any other error is unchanged, and a remote caller of `weather-mcp-http` still gets text with no host path.

## [1.74.11] - 2026-12-08

`get_marine_conditions` reads NOAA's national tide-station lists and picks the nearest station itself. When one of those lists held a row the server could not read, it skipped the row without a word. If the skipped row was the nearest station, the answer showed a farther station as the nearest, or said that no station was nearby. Separately, when a station's newest water-level or water-temperature row had no value, the answer showed the older reading behind it as the latest. Both now say what is known instead. No live answer changes today: the station lists read on 2026-12-08 had no unreadable rows.

### Fixed

- **`get_marine_conditions`: a CO-OPS station list with a row the server could not read no longer names a station or claims coverage.** When the tide, water-level or water-temperature station list has a row with no id, an id NOAA's data service does not accept, no usable position, or a row that is not an object, the part prints its own failure line (for example `Tide predictions could not be retrieved.`), the coverage line is not printed, and the list is not cached, so the next call reads it again. The server logs one warning with the number of skipped rows and the total, and no coordinate or station id. When the newest water-level or water-temperature row has a time but no usable value, the part says the station published no recent reading and does not show the older value. The other parts, the modelled section below and the rest of the marine report still render. Where the tide part fails, the modelled high and low tide list below it is shown.

## [1.74.10] - 2026-12-08

`weather-mcp-http` showed the server's `WEATHER_DEFAULT_LOCATION` value to every remote caller. The tool list quoted it, and so did the error for a default that could not be resolved. The value is the operator's own text, and it can be a home address. A remote caller now learns that a default exists, but not the text that sets it. The stdio server is unchanged.

### Fixed

- **`weather-mcp-http`: the configured default location text no longer reaches a remote caller.** The tool list says that the server's default location is used when no location is given, and does not quote it. When the default is a `"lat,lon"` pair out of range, or a place name that no lookup service matches, the error names `WEATHER_DEFAULT_LOCATION` without its value and says that the server's operator must correct it. When every lookup service is down, the error says that geocoding failed and gives the outage text. A remote caller still gets weather for the default, with the `— server default` line that shows the resolved name and coordinates. A default set to a saved alias still shows that alias in that line, and in the error for a saved entry that is broken. Output on the stdio server is unchanged.

## [1.74.9] - 2026-12-08

`get_alerts` could hide a live warning in Europe and in the countries with a national alert feed. A cancellation or update names the message it ends by sender, identifier and sent time, but the server matched on the identifier alone. When two issuers used the same identifier, a cancellation from one also hid the other's warning. An update that kept its own identifier also hid itself. Both could end in a false "no active warnings" line. Now a reference ends only the message it names. When the match is not certain, the warning stays on screen.

### Fixed

- **`get_alerts`: a cancellation or update from one issuer no longer hides a warning from another issuer that uses the same identifier.** This applies to the MeteoAlarm feeds in Europe and to the national alert feeds (India, the Philippines, Indonesia, Mexico, Brazil, Argentina, Colombia, Saudi Arabia, New Zealand). A CAP reference names one message by sender, identifier and sent time, and the tool now matches it that way. An update that keeps its own identifier no longer hides itself. A reference with only an identifier, or only a sender and identifier, retires a warning only when exactly one message carries that identifier. When the match is ambiguous, or names no message in the feed, nothing is retired and the warning stays on screen. No sampled live MeteoAlarm feed shows either case, so ordinary output is unchanged. `get_weather_summary` shows the same answer in its alerts section.

## [1.74.8] - 2026-12-08

`get_alerts` could print the ✅ all-clear for a point in Canada or Japan when it had read only part of the official feed. In Canada, GeoMet can split its answer into pages, and only the first page was read. In Japan, a warning entry the server could not read was dropped without a word. Either way, a warning in force could hide behind a "no active alerts" line. Now the whole answer is read where it can be. Where it cannot, the answer says so and is not an all-clear. Complete answers are unchanged.

### Fixed

- **Canada: `get_alerts` no longer shows an all-clear when it could not read every alert GeoMet lists for the area.** The tool now reads every page GeoMet returns for the area, up to five pages. If the read still stops short, the answer says how many alerts it could read and, when GeoMet gives a total, how many GeoMet lists. With no active alert among those read, it says this is not an all-clear, in place of the ✅ line. Alerts that were read still show, with a note above them that more may be in force. `get_weather_summary` shows the same answer in its alerts section.
- **Japan: a warning entry that could not be read no longer lets its area show as all-clear.** When a JMA bulletin carries a warning entry for the area that the server could not read, the answer says so in a note. If no readable warning is in force there, the area shows as unconfirmed, not with the ✅ line. Readable warnings for the area still show, below the note.

## [1.74.7] - 2026-12-08

`get_agricultural_weather` averages each day's hourly soil values, and `get_historical_weather` takes each day's high and low from hourly temperatures. Both treated a day as complete once it had 24 hourly values, so a day that repeated one hour and missed another still counted. A day now needs 24 different hours, with none repeated. No answer seen from Open-Meteo repeats an hour, so ordinary output is unchanged.

### Fixed

- **A day with a repeated hour no longer counts as a complete day in soil averages and degree-day totals.** `get_agricultural_weather` averages each day's hourly soil values, and `get_historical_weather` takes each day's high and low from hourly temperatures for its degree-day line. Both counted a day as complete when it had 24 hourly values, so a day that repeated one hour and lacked another still counted. A day now counts only when it has 24 different hours, each with a value, and no hour repeated. Otherwise the soil tables print `—` for that day, and the degree-day line leaves the day out and counts it: "over N of M days". No live Open-Meteo answer seen so far repeats an hour, so ordinary output is unchanged.

## [1.74.6] - 2026-12-08

The first `get_climate_trend` request for a place reads every day since 1950 in one archive request. Open-Meteo sometimes takes longer than 30 s to answer it, and the request then failed while most of the tool's time was still unused. It now waits for the rest of that time. A refused archive request also stops writing a second, error-level log line.

### Fixed

- **A slow first `get_climate_trend` request for a place now has the tool call's budget, not the request timeout.** A first request reads every day since 1950 in one archive request, and Open-Meteo can take longer than 30 s to answer it. At the default settings it failed at 30 s with `The Open-Meteo weather service is temporarily unavailable`. It now waits up to the rest of the tool call's budget, 55 s at the default. An answer that arrives in that time renders exactly as a fast one. A request that is still unanswered at the end of the budget gets the same error text as before. A connection that does not open within 5 s still fails at 5 s. Every other Open-Meteo request keeps `API_TIMEOUT_MS`.
- **A climate trend or climate normals pull that Open-Meteo refused no longer adds an error-level log line.** For a rate limit or a bad request (HTTP 400), the server already logs its own warning. The pull then logged a second line at error level, `Failed to fetch climate trend table` or `Failed to compute climate normals table`. It now leaves that line out. A server error, a timeout or a failed connection still logs it.

## [1.74.5] - 2026-12-08

Two things went wrong when Open-Meteo refused a request. Error results quoted Open-Meteo's own wording, which this server does not control. And a spent daily or hourly limit was retried three more times, spending several seconds of the call before the same refusal came back. Error results now carry fixed text, and a daily or hourly limit is answered at once with the time it resets.

### Changed

- **Open-Meteo error results no longer quote Open-Meteo's own reason text.** A request Open-Meteo rejects (HTTP 400) reads `Invalid request parameters`, followed by the existing checklist of coordinates, date range and parameters. Any other 4xx status that is not a rate limit reads `Request failed`. Before, both put Open-Meteo's own words in the error, for example `Cannot initialize WeatherVariable from invalid String value …`. The server logs the upstream text to stderr only with `LOG_PII=true`. A refused status of the second kind now logs one warning with the service and the status, where before it logged nothing. A redirect (3xx) keeps its own text, for example `Open-Meteo returned status 302, a redirect this server does not follow.` A `get_weather_summary` section shows the error's short text, not these user texts. For a 400 that is the same fixed text. For any other 4xx it is `Open-Meteo API error (<status>)`, as before.

### Fixed

- **A spent daily or hourly Open-Meteo limit is answered at once, not after three retries.** Open-Meteo refuses every request for the rest of the UTC day once this server's daily limit is spent, and for the rest of the hour once its hourly limit is. The server retried that refusal three times, with up to about 7 s of waiting, and on the archive each retry spent more of the allowance. It now answers after the first refusal with a fixed sentence that names when the limit resets: `Open-Meteo's daily request limit for this server is reached. It resets at 00:00 UTC.` or `Open-Meteo's hourly request limit for this server is reached. Try again in the next hour.` The climate normals pull also skips its one retry for these two limits. A daily or hourly `get_forecast` on `auto` still answers from MET Norway in that case, now without the retries first. The minutely nowcast, the seasonal outlook, `compare_models` and `ensemble_spread` have no MET Norway fallback, so they return the limit sentence. A `get_weather_summary` section keeps its own text, `Rate limit exceeded for Open-Meteo`, for these limits as for any other. Any other rate limit, the per-minute limit included, is retried as before and keeps its old text.

## [1.74.4] - 2026-12-08

Asked for fire weather over a lake or the sea, `get_current_conditions` reported the topsoil there as "very dry". The model returns a soil moisture of zero at a water grid cell, and the server banded that zero as the driest soil. A fire-weather answer should not call water dry. The line now says the cell is water instead of giving a value.

### Fixed

- **`get_current_conditions` with `include_fire_weather` no longer calls a lake or the sea "very dry".** On the Open-Meteo path, the dryness context gave a water grid cell's topsoil moisture as `0.00 m³/m³ (very dry)`, because the model reports 0 in every soil layer of a water cell. Where the model's grid cell is water or ice, the topsoil line now says so in place of a value: `- **Topsoil moisture (top 1 cm):** not shown: the model's grid cell at this point is water or ice.` A cell counts as water only when both of the top two soil layers read exactly 0. The vapour-pressure deficit line, the Fosberg index and the footer are unchanged. The request asks Open-Meteo for one more variable (the 1-3 cm soil layer) only when the flag is set; a request without the flag is unchanged.

## [1.74.3] - 2026-12-08

The observed marine section could say "no station nearby" for a whole day on the strength of a station list nobody had checked. An empty, mismatched or error-carrying list from NOAA's tide service was cached as if it were the real list. It is now treated as a failure, so the section says the part could not be retrieved, and the next call asks again.

### Fixed

- **A bad CO-OPS tide or water-level station list is now a failure, not "no station nearby".** `get_marine_conditions` reads NOAA's national tide-prediction and water-level station lists to find the nearest station. A list that came back empty was read as "no station nearby" and cached for 24 hours. A list that carried an error or a count that differs from its list was used as it stood. Each of these is now refused: the part says `Tide predictions could not be retrieved.` or `The current water level could not be retrieved.`, the coverage line is not printed in its place, and nothing is cached, so the next call asks again. The water-temperature station list already worked this way.
- **CO-OPS station names render on one line.** A station name is NOAA's text. A line break, a control character or a direction-override mark in it now becomes a space, and a run of spaces becomes one. One live name changes: NOAA publishes the Kalgin Island tide station as `Kalgin Island (north end),  Cook Inlet` with two spaces, and it now reads with one.

## [1.74.2] - 2026-12-08

Canada read two different air quality scales, split by a latitude line. Toronto, Montréal, Ottawa and Victoria led with the US AQI because the boxes drawn around the US cover them, while Calgary and Vancouver led with the European index. Near the border, the point's country now decides, so every Canadian point leads with the same scale.

### Changed

- **Southern Canada now reads the European AQI as its primary index, as the rest of Canada does.** `get_air_quality` picked the primary scale from boxes drawn around the US, and those boxes also cover Toronto, Montréal, Ottawa, Victoria and Whitehorse, so those cities led with the US AQI. Where the US boxes overlap the box drawn around Canada, the point's country now decides: `ca` gives the European AQI, and any other country keeps the US AQI. For Toronto the primary block now reads `European Air Quality Index`, the US AQI moves to the secondary line, and the forecast lines say `EU AQI`. Points outside the overlap, such as Denver, Calgary and London, are unchanged.
- **Northern-US points given by coordinates make one country lookup.** A saved or geocoded place uses its stored country code. Otherwise the coordinates, rounded to 4 decimal places, go to Nominatim's reverse lookup, which is cached and shared with the AQHI section's own check. If the lookup fails or takes more than 6 seconds, the point keeps the US AQI, so Seattle's answer is unchanged either way. In `get_weather_summary` the air-quality section makes no lookup: a saved or geocoded place uses its country, and a point given by coordinates keeps the US AQI.

## [1.74.1] - 2026-12-08

"Where do these normals and records come from?" had no answer in the output. The climate-context lines gave numbers without naming the station behind them, a records line could not say that its station had closed years ago, and normals from NCEI's own service were labelled with the wrong 30-year period.

### Changed

- **The climate-context lines name their stations.** With `include_normals` on `get_forecast` or `get_current_conditions`, the normals from NCEI's own service (`NCEI_API_TOKEN`) now carry a `**Normals station:**` line with the station's name, distance and elevation, as the keyless RCC ACIS normals already did. The record high and low now carry a `**Records station:**` line with the station's name and its distance from your point. Before, neither said which station the numbers came from.
- **A records station that stopped reporting shows its last year.** The records come from the nearby station with the longest record, and that station may have closed. The records line now reads `records 1840–2003` for such a station, in place of `records since 1840`. Toronto's records station, `TORONTO`, has no data after 2003, so a record set since then cannot appear there; the line now says so. A station with data in the current or previous year still reads `records since <year>`. The choice of station is unchanged.

### Fixed

- **Normals from NCEI's own service now say 1981-2010.** With an `NCEI_API_TOKEN`, US normals come from NCEI's CDO dataset `NORMAL_DLY`, which holds the 1981-2010 normals. The answer said "Climate normals based on 1991-2020 data". For Boulder, CO on 07-15 the server's values were 88.2 °F and 57.6 °F, the same as NCEI's 1981-2010 file; the 1991-2020 normals are 88.4 °F and 57.3 °F. The answer now says `*Climate normals based on 1981-2010 data*` and `*Source: NCEI 1981-2010 station normals*`. The values are unchanged. The keyless RCC ACIS and Open-Meteo normals are the 1991-2020 period and still say so.

## [1.74.0] - 2026-12-07

"Has it got warmer here since 1950?" had no direct answer here. The server could fetch any past day, but it did not turn 76 years of them into a trend or say how sure that trend is. The new `get_climate_trend` tool does, for any point on Earth.

### Added

- **`get_climate_trend`: the observed temperature and precipitation trend at a point.** Ask with coordinates, a saved location or a place name, as with any other tool. The answer gives the change per decade in annual mean temperature and in annual total precipitation from 1950 to the last complete year, each with a 90 % range, the change along the fitted line, the period mean and the number of years counted, for example `**Trend:** +0.40 °F per decade (90 % range +0.28 to +0.51): warming.` for New York. The verdict (`warming`, `cooling`, `wetter`, `drier` or `no clear trend`) is read from the range as displayed, so the word always agrees with the numbers. `start_year` starts the trend later, up to 29 years before the last complete year, so every trend has at least 30 years. Temperatures and precipitation follow your unit settings. It is in the `full` and `all` presets (aliases `climate_trend` and `climate`), not in `basic` or `standard`, and `get_weather_summary` does not include it.
- **An honest range.** The fit is ordinary least squares on annual values, and the 90 % range allows for year-to-year persistence (lag-1 autocorrelation of the residuals). Only complete years count; an incomplete year is named in its section. A variable with fewer than 30 complete years says so and is not fitted, and when persistence leaves fewer than 10 effective years the range is withheld rather than shown too narrow.
- **ERA5, and says so.** The values are ERA5 reanalysis through the Open-Meteo archive, for a grid cell of about 25-30 km. Every answer states that this is a model reconstruction and not a station record, that the years before 1979 are less constrained, that reanalysis precipitation trends are less reliable, and that a trend is not a projection.
- **A heavy request, made once.** One uncached trend reads every day since 1950 and counts as about 397 of Open-Meteo's 600 free requests per minute, and about 4 % of the 10,000 a day per IP address that the history, normals and agriculture archive reads share. The request is made once and never retried; a rate limit is an error that says when to try again (after a minute, within the hour for the hourly limit, or after 00:00 UTC for the daily limit). The annual table is cached per place, so a repeat for the same place, with any `start_year`, makes no request.
- **Kept on disk once the period is closed.** When every year in the table is complete and the last year ended more than 7 days ago, the table is also kept in `~/.weather-mcp/archive-cache/` beside the normals tables, one file of about 6 KB per place, so a new session pays nothing for a place already asked about. A table with an incomplete year, or one fetched in the first days of January, stays in memory only. The file is used only when it validates; one that fails is fetched again and replaced. Each file holds the coordinates rounded to 2 decimal places (about 1 km), so the directory also records which places climate trends were asked for. `WEATHER_ARCHIVE_DISK_CACHE=false` or `CACHE_ENABLED=false` turns it off, as for normals.

## [1.73.0] - 2026-12-07

Every new session paid for the same climate normals again. The 1991-2020 table behind `include_normals` was kept only in memory, so each restart fetched 30 years of archive data per location, and a busy day ran into the Open-Meteo archive's daily limit. The table now stays on disk after its first fetch.

### Added

- **Climate normals are kept on disk.** When `include_normals` computes normals from the Open-Meteo archive, the server now keeps that location's 1991-2020 table in `~/.weather-mcp/archive-cache/`, one file of about 38 KB per location. A new session reads the table from there and does not fetch it again. Before, every new session paid for it again: the archive allows 10,000 weighted units a day per IP, and one table costs about 235. The NCEI and RCC ACIS normals are not stored. Only a complete table is written, and a file is used only when it validates; a file that fails is fetched again and replaced. A file the server cannot read is ignored and never overwritten. The 1991-2020 period is closed, so the files do not expire. At most 500 are kept, the oldest removed first. The server creates the directory `0700` and each file `0600`. Each file holds the coordinates rounded to 2 decimal places (about 1 km), so the directory records which places normals were asked for; on `weather-mcp-http` that is every remote caller's places, on the host. To remove the record, delete the directory. To turn the cache off, set `WEATHER_ARCHIVE_DISK_CACHE=false` (`true`/`false`/`1`/`0`, any case; any other value warns on stderr and leaves it on). `CACHE_ENABLED=false` also turns it off. The answer is the same text whether the table came from disk or from the archive.

## [1.72.0] - 2026-12-07

"Is the soil warm enough to plant?" had no answer here. The server knew the air temperature and the rain, but not the soil, the heat a crop has had or how fast a field dries. The new `get_agricultural_weather` tool gives those numbers for the next 7 days, for any point on Earth.

### Added

- **`get_agricultural_weather`: soil, growing degree days and evapotranspiration at a point.** Ask with coordinates, a saved location or a place name, as with any other tool. The answer has a daily table of growing degree days (GDD), reference evapotranspiration (ET0) and precipitation with 7-day totals, a GDD summary, the daily mean soil temperature at 0, 6, 18 and 54 cm, and the daily mean soil moisture in five layers from the surface to 81 cm, as a percent of water by volume. `crop` sets the GDD base: corn and soybean use 10 °C (50 °F) with a 30 °C (86 °F) cap, by the modified method that holds the day's high and low between the two; wheat uses 0 °C and cotton 15.6 °C; with no crop the base is 10 °C. The answer says these are project heuristics from common published conventions, not an official rating. `base_temperature` replaces the crop's base with your own, in your temperature unit, and drops the cap. Temperatures, GDD (°F-days or °C-days), ET0 and precipitation follow your unit settings. It is in the `full` and `all` presets (aliases `agriculture`, `agricultural_weather`, `farm`, `soil` and `gdd`), not in `basic` or `standard`, and `get_weather_summary` does not include it.
- **A season total since planting.** `start_date` (`YYYY-MM-DD`, up to 366 days back) adds the GDD total since that date from the Open-Meteo archive, through the day before the forecast starts, and that total plus the next 7 days, for example `**Since Sep 8 (through Dec 6, Open-Meteo archive):** … °F-days (90 of 90 days).` A start date on or after the point's local today sums the forecast days only and makes no archive request. When the archive cannot be read, the line says `could not be retrieved from the Open-Meteo archive; the 7-day total above still stands.` and the rest of the answer is unchanged.
- **Modelled, and says so.** Every value is from the DWD ICON model through Open-Meteo, for the model's grid cell, and the answer opens by saying it is not measured in the field. Where that cell is water or ice, the answer shows `No soil data: the model's grid cell at this point is water or ice.` in place of the soil tables, rather than water temperatures labelled as soil; the GDD and ET0 still show. ET0 is labelled as the FAO-56 reference for a well-watered grass surface, not your crop's water use. A refused `crop`, `base_temperature` or `start_date` makes no request. A failed or unreadable forecast is an error and is not cached. The forecast is one Open-Meteo request, cached for 2 hours; the season total is at most one archive request.

## [1.71.0] - 2026-12-07

`get_marine_conditions` showed a measured water temperature only where an NDBC buoy reported one within 50 km; everywhere else the only figure was the modelled sea surface temperature. NOAA CO-OPS measures water temperature at about 200 tide and harbour stations, from San Francisco Bay to Lake Superior to Guam, and publishes a new reading every six minutes. The observed section now shows the nearest of those readings.

### Added

- **Observed water temperature in `get_marine_conditions`.** Near US coasts, the Great Lakes, Alaska, Hawaii, Puerto Rico, the US Virgin Islands, Guam and American Samoa, the observed section now has a `### Water temperature` part between the water level and the buoy. It names the nearest NOAA CO-OPS station within 25 km and its distance, and shows the station's newest reading in °F and °C with its time and age, for example `**Water temperature:** 81.1°F (27.3°C)`. CO-OPS marks some water-temperature sensors as inactive; those stations are skipped, so San Francisco gets Richmond's reading rather than a permanent "no recent reading" line. A reading older than 3 hours, flagged by CO-OPS or outside −5 to 50 °C reads `Station <name> (<id>) published no recent reading.`, and an older reading is never shown in its place. A failed lookup reads `The water temperature could not be retrieved.` and never fails the tool. The buoy's water temperature and the modelled sea surface temperature still show: each is labelled with its own place or as modelled. CO-OPS receives only the station id, never your coordinates. The part is one request, not retried; the station list is cached for 24 hours and the reading for 6 minutes.

## [1.70.0] - 2026-12-07

For a place in Canada, `get_air_quality` gave only a model index on a scale picked by a latitude box. Toronto read the US AQI and Calgary the European EAQI. Neither is the number Canadians are given. Canada publishes its own Air Quality Health Index (AQHI), observed hourly and forecast twice a day for 134 communities. The answer now includes it near those communities.

### Added

- **Canada's Air Quality Health Index in `get_air_quality`.** For a point within 25 km of an AQHI community, in Canada, the answer adds a `## Air Quality Health Index (Canada)` section after the main index and before UV. It names the community and its distance. It shows the latest observed AQHI with its category and local time, for example `**Observed:** 2 — Low Health Risk (12/7/2026, 3:00 AM EST)`. It shows Environment and Climate Change Canada's public period forecast with its issue time, for example `- **Tomorrow (Mon Dec 7):** 2 — Low Health Risk`. Values above 10 read `10+` and Very High Health Risk. One line says the AQHI is a different scale from the model index above it and comes from monitoring stations, so the two can differ. The section ends with ECCC's source line and the attribution its Data Server End-use Licence prescribes.
- **Honest gaps.** Québec and parts of the North publish AQHI forecasts but no observations. There the section reads `**Observed:** no observation is published for this community.` and still shows the forecast. An observation more than 3 hours old, or a forecast issued more than 24 hours ago, is named as such and not shown as current. A part that could not be fetched reads `not available.`

The section adds to the answer and replaces nothing: the main index, pollutants and hourly forecast are unchanged. It does not appear in `get_weather_summary`. It does not appear for Canadian places farther than 25 km from a community, such as Banff, or for US places near the border, such as Detroit. When the community list, the country lookup or both parts fail, or the section takes longer than 6 seconds, it is left out. Its absence says nothing about air quality: Canadian air-quality advisories and statements come through `get_alerts`. ECCC receives only the community's id, never your coordinates. A point near a community whose country is not yet known costs one reverse lookup. The section makes up to three ECCC requests, each capped at 5 seconds and not retried. The community list is cached for 24 hours, observations for 15 minutes and forecasts for 30 minutes.

## [1.69.22] - 2026-12-07

`get_weather_imagery` can return a finished satellite map as an image. Three sentences beside that map said things the picture did not show. A map could say it came "with coastlines and borders" when the only outline was a small island hidden under the location marker. The disclaimers quoted a satellite delay of 20 to 30 minutes, while the scan time printed beside them read about an hour. The text now follows what the image shows and what the scan time says.

### Fixed

- **A satellite composite no longer claims outlines it does not show.** `get_weather_imagery` with `type: "satellite"` and `composite: true` said the map came "with coastlines and borders" whenever the outline layer drew a line anywhere in the window. A small island hidden under the marker, or a dark outline on a dark night scene, still counted. On 2026-12-07 Easter Island and Kiritimati both read "with coastlines and borders" over a map that showed none. The claim now reads the finished picture away from the marker: it says "with coastlines and borders" only when an outline shows there, and otherwise says that none show. The image is unchanged.
- **One sentence for a map with no outlines in view.** When no coastline or border shows, a radar or satellite composite now says *No coastline or border outlines show in this view.* It said *The outline layer drew no lines in this view.*, which described the layer and not the map. The sentence is about the drawn outlines only: a coastline can still be visible in the picture itself.
- **The satellite disclaimers no longer quote a delay.** The GOES disclaimer quoted a processing delay of roughly 20-30 minutes, and live reads measured 54 to 64 minutes; the Himawari-9 disclaimer quoted roughly 40 minutes or more. Both satellite disclaimers now end *Imagery is not live: the scan time printed with each image shows its age when the tile service reports it.* The `composite` parameter's description no longer promises coastlines.

## [1.69.21] - 2026-12-07

For US points, two sections come from RCC ACIS, the NOAA Regional Climate Centers' data service: the nearest-station climate normals that `include_normals` adds, and the official daily station record on `get_historical_weather`. Each one starts by asking ACIS for the stations near the point. When ACIS was busy, that question took longer than the server waited, so the section was missing on one call and present on the next. The server now waits longer when the call has time to spare.

### Fixed

- **A slow RCC ACIS answer no longer drops a station section.** The nearest-station climate normals (`include_normals` on US points, which fell back to Open-Meteo) and the official daily station record on `get_historical_weather` both start with a station search at RCC ACIS. That search was cut off after 5 seconds, and ACIS often takes 14 to 19 seconds when it is busy, so the section showed on one call and not the next. The search now waits up to 20 seconds when the call has time to spare, and still stops in time for the steps after it.

## [1.69.20] - 2026-12-07

`include_normals` adds climate normals and the date's record high and low to a forecast or current conditions. For the normals, the server looked for a nearby US weather station whenever a point fell inside rough boxes drawn around the United States. Those boxes also hold Toronto, Windsor and Vancouver, so a Canadian city could get a US station's normal from across the border or a lake. The records had the mirror fault: Detroit showed the records of Windsor, Ontario. A place you name now keeps to its own country. The normals for such a place will read differently after the upgrade.

### Changed

- **A Canadian place near the border no longer gets US climate normals and records.** `include_normals` on `get_forecast` and `get_current_conditions` takes US normals from the nearest US weather station. That search used rough boxes drawn around the United States, and those boxes also hold Toronto, Windsor and Vancouver. Windsor read Detroit's station normals, and with an `NCEI_API_TOKEN` Toronto read a New York station's normal from across Lake Ontario. A place given by name (a `city_name` or a saved location) that resolves to another country now gets the Open-Meteo normals, as other places outside the US do. The record high and low now come from a station in the place's own country: Detroit had shown the records of Windsor, Ontario, and Fort Erie, Ontario had shown Buffalo's. A place given by coordinates alone behaves as before.

## [1.69.19] - 2026-12-06

`get_alerts` and `get_weather_summary` ask OpenStreetMap which country a point is in. When that lookup was down, a point in southern Canada fell back to the rough US boxes and went to NOAA. The National Weather Service answered that the point is outside its alert area, and the answer stopped there, even when a Google Weather key was configured to cover such places. Now that key is asked, and the answer says why.

### Fixed

- **A point near the US border can now reach the Google alerts fallback when the country lookup is down.** `get_alerts` and `get_weather_summary` ask OpenStreetMap which country a point is in. When that lookup failed, a point inside the rough US boxes, such as one in southern Canada, went to NOAA. The National Weather Service then answered that the point is outside its alert area, and the answer stopped there, even with `GOOGLE_WEATHER_API_KEY` set. Now, with the key set, the Google Weather API is asked, and its answer says that the National Weather Service refused the point. A Google failure there fails the call, as it does on the other Google answers. Without the key, the answer is still the not-covered answer. A point whose country is known, such as Midway or Wake, keeps the not-covered answer. Answers when the lookup works are unchanged.
- **A NOAA alerts answer now says when the country lookup was down.** It carries the same note the other alert answers already carry: *the country lookup service was unavailable, so routing fell back to coordinate checks.* Before, the NOAA answer was the only one without it.

## [1.69.18] - 2026-12-06

`get_alerts`, `get_wildfire_info`, `get_river_conditions` and `get_weather_summary` ask OpenStreetMap which country a point is in. The server took the country code in the answer as given and kept it until restart. An answer it could not read, such as `usa` in place of `us`, was routed as an unknown country: at Seattle, alerts read "not yet available for USA" and wildfires came from the satellite source. An unreadable answer is now treated as a failed lookup, and the server asks again on the next request.

### Fixed

- **An unreadable country code from the country lookup is no longer remembered.** For a request by coordinates, `get_alerts`, `get_wildfire_info`, `get_river_conditions` and `get_weather_summary` ask OpenStreetMap which country the point is in. The server now accepts only a two-letter country code, trimmed and in any case, so `" US "` reads as the United States. Any other answer, such as `usa`, a number, or an address it cannot read, counts as a failed lookup. The tool then answers as it does when the lookup is down, and the server asks again on the next request. Before, such an answer was kept until the server restarted. It could send a US point to the satellite wildfire source, and an unreadable address at Toronto gave a US "No active wildfires found" all-clear. No live answer in these shapes has been seen. When the lookup returns a normal code, or no country at all, answers are unchanged.

## [1.69.17] - 2026-12-06

`get_wildfire_info` and `get_river_conditions` ask OpenStreetMap which country a point is in, and pick the wildfire or river authority from the answer. When that lookup failed, the server fell back to rough boxes drawn around the United States. Those boxes also hold Toronto, Montreal, Vancouver and Tijuana. At such a point the US authority found nothing, because it does not cover the point, and the empty answer was shown as an all-clear. An empty answer now says that coverage could not be confirmed.

### Fixed

- **A failed country lookup no longer gives a US all-clear near the border.** `get_wildfire_info` and `get_river_conditions` ask OpenStreetMap which country a point is in. When that lookup failed, a point inside the rough US boxes, such as Toronto, was answered by the US authority as if it were in the US. An empty NIFC answer read "No active wildfires found" and "The area is currently clear", and an empty NWPS answer read "No river gauges found" with advice to try a wider radius. Neither authority covers Toronto. The answer now says that coverage could not be confirmed and that an empty answer is not an all-clear, and it names the global source: `source: "firms"` for wildfires, `source: "openmeteo"` for rivers. The answer still comes from NIFC or NWPS, and it is not marked as an error. A US point also gets this wording while the lookup is down, with the line "If this location is in the United States …" that keeps the usual reading. Fires or gauges that are found still show as before, and answers when the lookup works are unchanged.

## [1.69.16] - 2026-12-06

Every tool that takes a place name (`city_name`, or `location_query` on `save_location`) looks it up with Census.gov, Nominatim and Open-Meteo. When all three were down, the error repeated the place name word for word. A long name came back whole, a name with line breaks broke the error's layout, and a name that contained a network word such as `ETIMEDOUT` came back reworded. The place name was yours to begin with, so the error now leaves it out.

### Fixed

- **Lookup errors no longer repeat the place name.** When every location-lookup service fails, the error no longer copies the place name you typed. A long or multi-line name no longer lands in the error, and a name that contains a network word such as `ETIMEDOUT` is no longer reworded there. The rest of the error is unchanged.

## [1.69.15] - 2026-12-06

`get_alerts` in Japan reads the warning bulletins of the Japan Meteorological Agency (JMA). XML lets a publisher write any character as a number, such as `&#x8B66;` for 警. The server left those numbers as they were. A warning name written that way showed as code and lost its English gloss, and a lifted warning written that way was shown as still in force. JMA writes its text directly today, so no live answer has been affected.

### Fixed

- **JMA warnings read characters written as numbers.** Warning names, statuses, area names and the issuing office in a JMA bulletin now decode decimal and hexadecimal character references (`&#35686;`, `&#x8B66;`), the same way the other national alert feeds already do. A warning whose status is written as a reference for 解除 (lifted) is now treated as lifted, the same as when JMA writes the word itself. A reference to a character that XML does not allow, such as a control character, is shown as the literal text rather than dropped. Decoded text still passes the same checks as before, so it cannot add headings, line breaks or text-direction controls to the answer. Answers for JMA bulletins as JMA publishes them today are unchanged.

## [1.69.14] - 2026-12-06

`get_weather_imagery` with `type: "satellite"` returns the latest GOES or Himawari-9 scan from NASA GIBS. The answer labelled that scan with the time of the request, so a scan taken an hour earlier read as if it were current. A satellite composite said the scan time was not available, but NASA GIBS reports it with every tile.

### Fixed

- **Satellite imagery shows the scan time GIBS reports.** A `get_weather_imagery` satellite answer (`type: "satellite"`) printed the request time as `**Timestamp:**`, beside a scan that was often 20 to 70 minutes old, and a satellite composite said the tile service does not report the scan time. Both now show the scan time that NASA GIBS reports for the tiles (`layer-time-actual`). The single frame prints `**Scan time:**` with the scan's age in minutes. A composite's credit names its scan time, or the earliest and latest when its tiles come from different scans. Where GIBS does not report the time, the answer says so. The request time stays in the `*Generated:*` footer. Radar answers are unchanged.

## [1.69.13] - 2026-12-06

`get_weather_imagery` with `composite: true` returns a finished radar or satellite map. The documentation, and the line under every satellite map, said the map showed coastlines and borders. The NASA GIBS outline layer behind them had started serving empty tiles, so every composite came back without a single line. A satellite scan with no outlines is hard to place on the globe.

### Fixed

- **Composite maps draw the coastlines and borders they claim.** A `get_weather_imagery` composite (`composite: true`) said it showed coastlines and borders, but the NASA GIBS outline layer it used served blank tiles, so the map had none. Composites now draw coastlines and national borders from the GIBS `Reference_Features` layer. When that layer draws nothing inside the map (over open ocean, for example), the attachment line says *The outline layer drew no lines in this view.* instead of claiming outlines. A map whose outlines could not be retrieved reads as before.

## [1.69.12] - 2026-12-06

In the US, the daily temperature records and station normals (`include_normals` on `get_forecast` and `get_current_conditions`) and the official daily station record in `get_historical_weather` come from RCC ACIS, requested by station id. The server took each answer to be for the station it asked about and cached it under that station, without reading which station the answer named. An answer for a different station would have been shown, and kept for later calls, under the wrong station's name.

### Fixed

- **US records, normals and observed station days are checked against the station that answered.** Each ACIS answer names the station it is for. The server now reads that name and refuses an answer for a different station before using or caching it. The records line or the observed section is then omitted, and the normals come from Open-Meteo, as they do when ACIS fails. An answer that names no station is still used, so a change in ACIS's answer format cannot turn these sections off. No mismatched answer has been seen; every answer for the requested station is unchanged.

## [1.69.11] - 2026-12-06

In the US, `get_current_conditions` reads the nearest NOAA weather station's latest observation. NOAA sometimes publishes that observation with its temperature, dewpoint, wind and pressure removed after a quality check, while the station's list of recent observations still holds the real readings. The answer then showed only visibility and cloud cover, from a station that had in fact reported.

### Fixed

- **A NOAA station whose latest observation arrives empty no longer gives a near-empty answer.** When NOAA's latest observation for a station has no temperature, dewpoint, wind or pressure, `get_current_conditions` and the current section of `get_weather_summary` now read the station's recent observation list. They show the newest real reading, with that reading's own time and age. If the list also fails or holds no usable reading, the answer is the same as before: NOAA can withhold the readings from a station's whole recent list for hours, and the server does not fill them in from another source. Every other answer is unchanged.

## [1.69.10] - 2026-12-06

`get_space_weather` reads four files from NOAA's Space Weather Prediction Center, and a section whose file could not be read says why and that it is not an all-clear. A file that failed for a reason inside the server, not a timeout, a refused connection or an answer from NOAA, still gave the reason as `unreachable`. That pointed a reader at NOAA or at their own network when neither was at fault.

### Changed

- **A `get_space_weather` section that fails for an unexpected reason no longer says the service was unreachable.** When a SWPC file fails for a reason other than a timeout, a refused connection or an HTTP answer, the section now reads `request failed unexpectedly` where it read `unreachable`, for example `Could not be retrieved (SWPC Kp index request failed unexpectedly) — not an all-clear.` The wording of every answer from the live service is unchanged.
- **The project's own checks against the live services are stricter.** The live tests for the CPC outlooks, SWPC, SNOTEL, the US Drought Monitor, SPC storm reports and Environment Agency flood warnings now skip only when the service could not be reached or answered with a server error. A fault in the server's own request now fails the test instead of being skipped as a network problem. No answer a tool gives changes: the CPC outlook, snowpack, drought and storm-report sections fail exactly as before.

## [1.69.9] - 2026-12-05

`get_space_weather` lists the space weather alerts and summaries that NOAA's Space Weather Prediction Center issued in the last 24 hours. SWPC sometimes cancels an alert it sent, for example a proton event alert issued in error. The cancelled alert still listed as an event that had happened, with the cancellation beside it as one more headline, so a reader could take a retracted event for a real one.

### Fixed

- **A cancelled SWPC alert or summary is no longer listed as having happened.** When SWPC cancels an alert or summary and names it by serial number, the cancelled message is left out of "Alerts and summaries, last 24 hours". The cancellation stays in the list as `Cancelled:` followed by the event it retracts, so a reader who saw the alert earlier can see that it was withdrawn. A cancellation that names no serial number is listed as SWPC sent it and removes nothing: the server does not guess which alert it means from the headline. Watches and warnings already handled cancellations and are unchanged.

## [1.69.8] - 2026-12-05

`get_alerts` can list every recent NWS message for a US location, not only the alerts in force, when you set `active_only: false`. NWS sends a cancellation under the same event name as the alert it ends, and often with the same severity. Those cancellations were listed with the severity marker of a live alert, sometimes first in the list, under a count that called them "active". A reader could take a watch that had ended, or had been replaced by a warning, for one still in force.

### Fixed

- **A cancelled NOAA alert no longer looks like a live one.** A cancellation now shows ✖️ in place of the severity marker, ` — cancelled` after the event name, and the line "This NWS message cancels the alert. It is no longer in effect." It is listed after every live alert. When NWS replaced the alert with another, for example a watch upgraded to a warning, the replacing alert is listed above it with its own marker. The default answer (`active_only: true`) and `get_weather_summary` list alerts in force only, so they show no cancellations.

### Changed

- **An NWS update is labelled.** A message that NWS marks as an update to an earlier alert shows ` (update)` after the event name, in `get_alerts` and in the alerts section of `get_weather_summary`. Nothing else in its block changes.
- **With `active_only: false` the count no longer says "active".** It reads `N alerts found`, followed by `(K cancelled)` when some of them are cancellations. An empty answer reads "No weather alerts for this location." The default answer keeps its wording.

## [1.69.7] - 2026-12-05

`get_alerts` reads several national warning feeds. Some of them list only recent warnings, so an empty list is normal, and the server checks that an empty answer really is the feed and not an error page. That check covered feeds in Atom format but not feeds in RSS format. An RSS feed of that kind that answered with a maintenance page would have been read as "no warnings in force". No feed the server reads today is of that kind, so no answer changes in this release; the gap is closed before one is added.

### Fixed

- **An RSS alert feed that lists only recent warnings is now checked as an Atom one is.** A maintenance or error page in place of the feed is refused rather than read as "no warnings". An empty entry in the list is counted as one that could not be read, not dropped. A feed with no recent warnings still answers "no warnings" when the page carries the feed's own title, link or description.

## [1.69.6] - 2026-12-05

For a river in Great Britain, `get_river_conditions` compares each nearby gauge's level with the typical range the Environment Agency publishes for it. That range comes from a separate request, and the Environment Agency is sometimes slow to answer it. When the request failed, the gauge quietly lost its comparison. It then looked the same as a gauge that publishes no range at all. So "we could not check" read like "there is nothing to check".

### Changed

- **A gauge whose typical range could not be fetched now says so.** In place of the comparison it shows `Against typical range: not checked — the Environment Agency's typical range for this gauge could not be retrieved`. The level is still shown, and the answer is not an error. A gauge that publishes no typical range still shows none, with no line.

### Fixed

- **The typical-range request waits at most 30 seconds.** At default settings that is the same wait as before. If you have raised `API_TIMEOUT_MS` above 30 seconds, this one request no longer waits that long.

## [1.69.5] - 2026-12-05

When several `get_river_conditions` requests for places in Canada arrived at once, some of them answered with the US gauge network's "outside coverage" note instead of Canada's own river gauges. The server finds out which country a point is in through a place-lookup service that it may ask only once a second. A request that waited its turn in that queue ran out of time before the answer came, and then went to the US network. Four requests at once lost one; eight lost five.

### Changed

- **A point on the US side near the border is not affected unless the queue is deep.** Detroit, for example, still answers from the US network. Only while several place lookups are already queued can it wait longer, up to the same 15 seconds, before the US gauges are asked.

### Fixed

- **`get_river_conditions` at a Canadian point now answers from Environment and Climate Change Canada's gauges when several requests arrive at once.** The country check now waits for its own turn in the queue and then gives the answer 3 seconds, as a request that did not queue already got. It never waits more than 15 seconds from the request in total. Measured live with eight requests at once near Toronto: all eight answer from Canada's gauges, the slowest in about 7 seconds.
- **If the place lookup fails after waiting in the queue, the server no longer asks it a second time** for the same request.

## [1.69.4] - 2026-12-05

The National Weather Service refuses some points that this server sends it, for example Midway Atoll, Wake Island and Farallon de Pajaros, with "this point is outside the alert area". Until now, `get_alerts` turned that answer into an error, and `get_weather_summary` showed "alerts (unavailable)". Both read like an outage and invited a retry, when NWS had in fact said it does not cover the point.

### Changed

- **At a point the National Weather Service says is outside its alert area, `get_alerts` now answers instead of failing.** The answer says that NWS answered that the point is outside its alert area, and that no other official alert source was checked for this answer. It also says plainly that this is not an all-clear, because it cannot tell you whether alerts are in effect there. It is not an error result. `get_weather_summary` shows the same answer in its alerts section.
- **NWS's own answer decides, not a boundary drawn by this server.** Points NWS serves, such as Guam, Seattle or the Northern Mariana Islands, are unchanged. Any other NOAA error at a point still fails the call as before.
- **The answer is reused for five minutes**, so a repeat question makes no new request. The server log records the refusal once, as information, and no longer as a security event.

## [1.69.3] - 2026-12-05

Some National Weather Service alerts are named for the kind of message, not the hazard. A Special Weather Statement can be about fog, a thunderstorm or anything else. Before this release, at the default detail level, such an alert showed only its name, severity and times, so the reader could not tell what the hazard was without asking for full detail.

### Changed

- **A generic NWS alert now names its hazard at `summary` and `standard` detail.** This covers six alert types: Special Weather Statement, Short Term Forecast, Hazardous Weather Outlook, Marine Weather Statement, Severe Weather Statement and Hydrologic Outlook. The alert gets one line under its headline. The line reads **Hazard:** with NWS's own short headline, for example "AREAS OF DENSE FOG POSSIBLE TONIGHT". When NWS publishes none, it reads **From the description:** with the first sentence of the description, up to 200 characters. An alert with neither gets no line. `get_weather_summary` shows the same line in its alerts section.
- **Full detail and other alerts are unchanged.** At `detail: "full"` the whole description already shows, so no line is added. Alerts whose name already says the hazard, such as a Flood Watch, look exactly as before.

## [1.69.2] - 2026-12-05

The national alert feeds of Colombia, Saudi Arabia, New Zealand, Brazil, Argentina, Indonesia and Mexico are read through one strict parser. That parser had two gaps that could turn a real answer into a wrong one. In the first, blank entries in a feed's list could push a real warning past the 200-entry limit, so the warning was never shown. In the second, a feed that reported an error one level down in its header was read as a feed with no warnings. No live feed showed either shape when this release was tested, and today's answers are unchanged.

### Fixed

- **A blank entry in a national alert feed can no longer push a real warning out of the list.** Entries that carry no content (an empty item, a text-only item, or one with only attributes) no longer count toward the 200-entry limit. They are reported in the "could not be read" count, as before. A warning listed after 200 of them is now shown.
- **A national alert feed that reports an error inside its header is refused, not read as "no warnings".** An error anywhere in the feed's header now makes the answer say the feed could not be read. Before, an error one level down was missed and the page showed ✅. An error inside a single entry still affects only that entry.

## [1.69.1] - 2026-12-05

At a point in Great Britain, `get_alerts` gives two answers: MeteoAlarm's weather warnings for the whole United Kingdom, then the Environment Agency's flood warnings near the point. The MeteoAlarm part ended with "✅ No active weather alerts for United Kingdom" even when a flood warning was in force in the section below, so a reader who stopped at the tick could miss it. Each answer now names its own source.

### Changed

- **At a Great Britain point, the MeteoAlarm answer is its own section and its all-clear names MeteoAlarm.** `get_alerts` and `get_weather_summary` now show a `## Weather warnings — MeteoAlarm (UK Met Office)` heading above the Environment Agency flood section. The coverage note says how each source is matched: MeteoAlarm at country level, the Environment Agency to flood areas within 1 km of the point, in England only. The empty line reads "✅ No active MeteoAlarm weather warnings for United Kingdom", followed by a line saying flood warnings are reported separately below. Every other country's answer is unchanged.
- **The server instructions and the two alert prompts say that an all-clear speaks for its own source.** When `get_alerts` lists more than one source, the briefing and trip prompts ask the model to report each source's answer, because an all-clear from one source is not an all-clear from the others. The instructions sent at connection say the same in one sentence.

## [1.69.0] - 2026-12-05

Satellite imagery came only from the two GOES satellites over the Americas, so a request for Tokyo, Sydney or Manila got a note saying there was no coverage. This release adds Japan's Himawari-9 for East Asia, Australia and the western Pacific, and picks the satellite nearest each point.

### Added

- **`get_weather_imagery` shows Himawari-9 satellite imagery for East Asia, Australia and the western Pacific.** Satellite imagery came from GOES-East and GOES-West only, so a point in Tokyo, Manila, Sydney or Jakarta got a frame URL that rendered blank, and `composite: true` returned *No GOES satellite coverage at this location*. The satellite is now the one whose sub-point is nearest the point's longitude: GOES-East (75.2°W), GOES-West (137.2°W) or JMA's Himawari-9 (140.7°E), from NASA GIBS as before. Himawari-9 is served as AHI clean infrared (Band 13), the one Himawari layer on GIBS with data day and night; GIBS has no Himawari GeoColor. It shows cloud-top and surface temperature, not true colour: grey where warmer than about −20 °C, colder brighter, and a colour scale for the coldest cloud tops. The frame text gives `**Coverage:** East Asia, Australia and the western Pacific` and `**Source:** NASA GIBS (JMA Himawari-9 AHI clean infrared, Band 13)`; a composite says `latest available Himawari-9 clean infrared (Band 13) scan at zoom 5` and credits `Himawari-9 (Japan Meteorological Agency) via NASA GIBS`. The no-coverage note now reads *No geostationary satellite coverage at this location; the composite needs a point in the Americas, the eastern Pacific, East Asia, Australia or the western Pacific.*; Cape Town gets it, as can other points in Europe, Africa and the Middle East outside every disk. The GOES-East | GOES-West boundary moves from 115°W to 106.2°W, the midpoint of the two sub-points, so points between 115°W and 106.2°W (Phoenix, Salt Lake City, eastern Idaho) now get GOES-West; GOES-East and GOES-West rendered the same scene there in the live read. GOES output at every other point is unchanged. The other two boundaries are 178.25°W (GOES-West | Himawari-9) and 32.75°E (GOES-East | Himawari-9); both 180 and -180 go to Himawari-9. Same host, same tile checks, same 10-minute cache, same garnish posture: a failed tile still gives *Composite map unavailable for this request*. (`src/services/gibs.ts`, `src/services/basemap.ts`, `src/handlers/weatherImageryHandler.ts`, `src/server/weatherServer.ts`)

### Changed

- **Satellite imagery for points between 115°W and 106.2°W now comes from GOES-West.** The satellite is now the one nearest each point, so Phoenix, Salt Lake City and eastern Idaho moved from GOES-East to GOES-West. Side by side, the two showed the same scene there.
- **The composite no-coverage note names all three disks.** It now reads "No geostationary satellite coverage at this location; the composite needs a point in the Americas, the eastern Pacific, East Asia, Australia or the western Pacific." Cape Town, Paris and Cairo get it; London is inside the GOES-East view and gets an image.

## [1.68.0] - 2026-12-05

`get_forecast` gave a value for each day of the week ahead, but said nothing about whether the week after leans warm or cold, wet or dry. NOAA's Climate Prediction Center publishes exactly that every day, as the 6-10 and 8-14 day outlooks. This release adds them to US forecasts.

### Added

- **`get_forecast` shows NOAA's 6-10 and 8-14 day outlooks for US points.** A forecast gave values day by day, but nothing said whether the second week leans warm or cold, wet or dry. For a daily or hourly forecast with `days` of 6 or more (the default 7 included) at a point in the contiguous US, Alaska or Hawaii, the response now adds a `## NOAA 6-10 and 8-14 Day Outlooks (CPC)` section after any SPC line. It has one line per window with the most likely temperature and precipitation category and the NOAA Climate Prediction Center's probability of it, for example `**Dec 10-14 (6-10 day):** temperature 50% chance above normal · precipitation 36% chance near normal`, and a footer with the issue date. Where CPC favours no category, the variable reads `equal chances`, but only when the place is known to be in the US (a saved location or `city_name`); at raw coordinates it is left out, because the contiguous-US box also holds Toronto; it is also left out in the Aleutians east of 180°, where CPC's coverage is unverified. A variable that cannot be read, whose map is more than 2 days old, or whose window has ended reads `not available`; when all four fail, the section is left out with nothing said, and the forecast is unchanged. Puerto Rico, Guam and the other territories, a place whose known country is not the US, `granularity` `minutely` or `seasonal`, `compare_models` and `ensemble_spread` make no request, and `get_weather_summary` does not show it. Four requests to NOAA's map service with the coordinates rounded to 2 decimal places, each capped at 5 s and not retried; the four answers are cached together for 3 hours, only when all four could be read, so one render never mixes two issues; the section is skipped when the tool call has less than 10 s left. Output outside that domain, and with `days` of 5 or fewer, is unchanged. (`src/utils/cpcOutlook.ts`, `src/services/cpcOutlook.ts`, `src/handlers/cpcOutlookSection.ts`, `src/handlers/forecastHandler.ts`)

## [1.67.0] - 2026-12-05

`get_historical_weather` answered from NOAA's hourly observations for the last week and from Open-Meteo's reanalysis archive before that. Neither is the official daily record a weather station keeps: the hourly path had no snowfall at all, and the archive is a model's estimate of a grid cell. This release adds that record for US points, from the nearest qualifying station, under the existing answer.

### Added

- **`get_historical_weather` shows the official daily station record for US points.** It answered from NOAA's hourly observations for the last 7 days and from Open-Meteo's reanalysis archive otherwise; neither is the daily climate record a station publishes, and the hourly path had no snowfall at all. For a point in the US states or Puerto Rico, the response now ends, after the storm reports, with a section from RCC ACIS for the nearest station within 25 km (15.5 mi) whose daily temperature record covers at least 80 % of the range, or else the nearest precipitation-only station, which the section says. The heading and the line below it name the station, its distance and its elevation, for example `## Observed at WASHINGTON REAGAN NATIONAL AIRPORT (official daily record)` and `*3.3 mi from the point, elevation 13ft; official daily climate record via RCC ACIS.*` Ranges up to 31 days get one row per day with the high, low, precipitation, snowfall and snow depth; longer ranges show the totals only. The section covers the range through yesterday (UTC); today is not yet a record. The totals line is always there, for example `**Totals:** precipitation 2.08 in (plus trace) · snowfall 0.0 in over 6 of 7 days · warmest high 71°F (Nov 23) · coldest low 36°F (Nov 25)`. A value the station did not report reads `missing` and a trace reads `trace`, never 0; an amount reported in a later total says so on both days, and a total whose only amounts are in a later total reads `pending (reported in a later total)`. Snowfall and snow depth read in centimetres when the precipitation unit is millimetres. Recent days with nothing reported yet are left out, with `The station's record runs to <date>.`, which names the last day with a reading. The section is on both the archive and the recent NOAA path. It is garnish: when ACIS fails, no station qualifies or the tool call has too little time left, the section is left out with nothing said, and the answer above it is unchanged. Two ACIS requests, each capped at 5 s, not retried, cached like the historical data. Output outside the US, and for a place whose known country NWS does not serve, is unchanged. (`src/utils/acisObserved.ts`, `src/services/acis.ts`, `src/handlers/observedDaysSection.ts`, `src/handlers/historicalWeatherHandler.ts`)

## [1.66.0] - 2026-12-05

Without an NCEI API token, `include_normals` for a US point gave normals the server computed from Open-Meteo's gridded archive, not the official station normals NOAA publishes. The Regional Climate Centers' ACIS service serves those official 1991-2020 station normals with no key. This release asks ACIS first and names the station the normals come from, so most US points now get the same official figures a token used to buy.

### Added

- **Official US climate normals no longer need a key.** Without `NCEI_API_TOKEN`, `include_normals` on `get_forecast` and `get_current_conditions` computed US normals from the Open-Meteo archive. For a US point it now first asks RCC ACIS for NCEI's 1991-2020 station normals, from the nearest station within 25 km (15.5 mi) that publishes both a normal high and a normal low. The section then reads `*Source: NCEI 1991-2020 station normals via RCC ACIS*`, followed by a line naming the station, its distance and its elevation in your units, for example `**Normals station:** BOULDER — 0.3 mi away, elevation 5489ft`. A station with no precipitation normal for the date shows no precipitation line. With no qualifying station, or when ACIS fails, the Open-Meteo normals render as before, with no note. A rejected token's note now names the source that answered (`these are RCC ACIS station normals`). Output with a working token, and outside the US, is unchanged. The step makes two ACIS requests (the station list for the place, the table for the station), each capped at 5 s, not retried and cached like the other normals; it is skipped when the tool call has too little time left. (`src/utils/acisNormals.ts`, `src/services/acis.ts`, `src/utils/normals.ts`)

## [1.65.0] - 2026-12-04

For a point in Great Britain, `get_alerts` gave only the Met Office weather warnings from MeteoAlarm, matched to the whole country, and nothing about flooding. The Environment Agency publishes the flood warnings and alerts in force across England, matched to flood areas. This release adds them to `get_alerts` and the weather summary for points in England, and says plainly that Wales, Scotland and Northern Ireland have their own services.

### Added

- **`get_alerts` shows Environment Agency flood warnings for points in England.** A point in Great Britain got only the Met Office weather warnings from MeteoAlarm, matched at country level. It now also gets a `## Flood warnings — Environment Agency (England)` section below them, with the flood warnings and alerts in force for flood areas within 1 km of the point, as the Environment Agency matches them. Items use EA's own names (Severe Flood Warning, Flood Warning, Flood Alert), most severe first; an item no longer in force is never listed. `summary` gives counts (`**By severity:** Flood Alert: 1`), `standard` adds each item's area, river or sea, county, times and flood area ID (`🟡 **Flood Alert** — Upper Bristol Avon area`), and `full` adds the message verbatim. Times are as published, with no time zone. A point in Wales, Scotland or Northern Ireland reads a sentence that the Environment Agency covers England only and names the services that cover the others. A failed request is one line, `⚠️ Environment Agency flood warnings could not be retrieved — this is not an all-clear.`, beside MeteoAlarm's answer, and is not an error result; a MeteoAlarm failure still fails the call. The alerts section of `get_weather_summary` carries the same section. One request per call, not retried, cached for 5 minutes. (`src/utils/eaFloodWarnings.ts`, `src/services/environmentAgency.ts`, `src/handlers/alertsHandler.ts`)

## [1.64.0] - 2026-12-04

`get_space_weather` reported only one of NOAA's three space weather scales, the geomagnetic storm scale, and none of the watches and warnings NOAA's Space Weather Prediction Center issues. A radio operator or a pilot could not see a radio blackout, and nobody could see a storm watch for the days ahead. This release adds the radio blackout and solar radiation storm scales, and a section listing the SWPC watches and warnings in effect now.

### Added

- **`get_space_weather` shows NOAA's radio blackout and solar radiation storm scales.** It showed only the geomagnetic storm scale (G), though NOAA's scales file, which it already reads, also publishes the radio blackout (R) and solar radiation storm (S) scales. `## Geomagnetic Activity Now` now has a line for each, after the G line, from the same entry and with the same time, for example `**NOAA radio blackout scale:** below R1 (none) (as of 2026-12-05 00:55Z)`. Each day of the outlook adds NOAA's published chances for that date: `radio blackout chance: R1-R2 20%, R3 or greater 5% · solar radiation storm chance: S1 or greater 1%`. A value NOAA does not publish reads `not published`. When the scales file fails, the G line carries the failure and the R and S lines and chances are left out. It adds no request. (`src/utils/spaceWeather.ts`)
- **`get_space_weather` shows the SWPC watches and warnings in effect.** A new `## SWPC Watches and Warnings` section, second in the reply, reads SWPC's 30-day message log and works out on every call what is in effect now: the newest geomagnetic storm watch with its days from today on (`Sat Dec 5: G1 (Minor)`), and each warning with its validity, extensions and cancellations applied. Alerts and summaries issued in the last 24 hours follow in their own sub-section. With nothing in effect, the section says so in one sentence with the time of the newest message in the feed. The section is contract: a failed fetch is one `Could not be retrieved (…) — not an all-clear.` line, never "none in effect", and a log the server cannot read is refused whole. A watch or warning message it cannot read is named under `**Could not be read**`, never dropped, and its kind then does not read "none in effect". The log is global, so no coordinate is sent; it is fetched once without retry and cached for 5 minutes. The reply is now an error result only when all four SWPC files fail. (`src/utils/swpcAlerts.ts`, `src/services/swpc.ts`, `src/handlers/spaceWeatherHandler.ts`)

## [1.63.1] - 2026-12-04

Argentina's weather service began linking its heat-wave warnings from a new web address that the server did not accept, so an active heat warning in Argentina was reported as "could not be loaded" instead of being shown. This patch fetches those warnings from SMN's main address, which serves the same documents.

### Fixed

- **Argentina's heat-wave warnings, which SMN now links on `forms.smn.gob.ar`, load again;** they are fetched from `ssl.smn.gob.ar`, which serves the same documents, and `forms.` is not added to the feed allowlist. A link on any other unlisted host is still refused and disclosed as "could not be loaded — not an all-clear". (`src/utils/capParse.ts`, `src/services/nationalCap.ts`)

## [1.63.0] - 2026-12-04

The NOAA daily forecast said how likely rain was but not how much. NWS publishes a forecast liquid amount in the grid data the forecast already reads, so each daily period now shows it. Hourly output, the Open-Meteo path and `get_weather_summary` are unchanged.

### Added

- **The NOAA daily forecast shows how much rain each period is forecast to get.** It showed only the chance of precipitation, though NWS publishes a liquid precipitation amount (QPF) in the grid data the forecast already reads. Each daily period now gets a `**Precipitation:**` line in its header lines, after the chance line when that is shown, for example `**Precipitation:** 0.16 in` (`4.1 mm` in metric). The grid publishes amounts over intervals of 2 to 12 hours that do not line up with the forecast periods, so each interval is shared out by how much of it falls inside the period. For a period already under way, NWS starts the period at the current hour, so its amount covers only the rain still ahead and shrinks as the period goes on. A period the grid does not cover from start to end gets no line. The line shows only when the amount rounds above zero in your precipitation unit, so no line does not mean no rain; the chance line gives the likelihood. It does not depend on `include_precipitation_probability`. On 2026-12-04, San Juan showed amounts on all 14 periods and Phoenix on two, each matching a hand sum of the grid data in inches and millimetres. A failed grid read, or a QPF series in a unit other than millimetres (one warning), gives no line and the forecast still answers. NWS can update the grid hours apart from the period text, so the two can disagree. Not on hourly NOAA output, the Open-Meteo path or `get_weather_summary`. The amounts, the severe-weather section and the snow-and-ice section share one grid read, so the line adds no request. (`src/utils/gridpointSeries.ts`, `src/handlers/forecastHandler.ts`)

## [1.62.0] - 2026-12-04

The NOAA forecast now carries NWS's own heat guidance. Before this release its heat-stress line was always our estimate, which assumes full sun and can overstate heat stress by one or two bands. NWS publishes both a daily HeatRisk rating and a WBGT forecast in the grid data the forecast already reads. This release shows the first and uses the second where it is usable. Open-Meteo forecasts and current conditions are unchanged.

### Added

- **NWS HeatRisk on the NOAA forecast.** NWS publishes HeatRisk, a daily 0–4 heat rating against local climate, in the same grid data `get_forecast` already reads, and the forecast did not show it. A day whose rating at local noon is 1–4 now gets one line in NWS's own words, for example `🌡️ **NWS HeatRisk (Moderate, level 2 of 4):** Affects those who are sensitive to heat, especially those without cooling/hydration, and some health systems and industries.` The line appears whatever the temperature, because HeatRisk is relative to local climate: on 2026-12-04, Key West showed level 2 and San Diego level 1 on days with highs of 68–72 °F. It is on the NOAA path in the contiguous US only; NWS publishes no HeatRisk for Hawaii or Puerto Rico. Level 0 shows nothing, and so does a failed read, so no line is not an all-clear. On a day with heat or cold lines, the order is cold, HeatRisk, heat. In hourly output, the per-day block header drops "(estimates)" when it holds an NWS line. It reads the grid data the forecast already fetches, so with caching on it adds no request while that read succeeds. When the read fails, nothing is cached, so the forecast's snow-and-ice section tries once more: one extra request, not retried. (`src/utils/nwsHeatRisk.ts`, `src/handlers/forecastThermalStress.ts`)

### Changed

- **The NOAA forecast's heat line uses NWS's own WBGT forecast where NWS publishes a usable one.** On the NOAA path the heat-stress line was always our estimate from temperature and humidity, assuming full sun. Under clouds or at the edge of the day that overstates heat stress, and it could disagree with NWS's published figure. NWS publishes a WBGT forecast that follows the sun, in the same grid data. On a day that passes the existing heat gate, the line now takes its value and hour from that forecast, reads `WBGT 83°F around 12:00 PM (NWS forecast)`, and drops the full-sun caveat. In Key West on 2026-12-04 that changed `Extreme`, estimated 91 °F, to `Elevated`, 83 °F. Where NWS's peak is below the 80 °F display threshold, no heat line shows, as in Honolulu that day. The estimate stays where the series is not usable: a unit other than °C, or a value held for more than 24 hours (San Juan's grid holds one value for nearly eight days). The Open-Meteo path and `get_current_conditions` are unchanged. (`src/handlers/forecastThermalStress.ts`, `src/utils/thermalStress.ts`, `src/utils/gridpointSeries.ts`)

### Fixed

- **A malformed entry in NWS grid data no longer drops the forecast's heat and cold lines.** A `null` in one of the grid's value lists stopped every heat-stress, frostbite and HeatRisk line for that call. The entry is now skipped and the rest of the series is read. (`src/utils/gridpointSeries.ts`)

## [1.61.4] - 2026-12-04

A fix-only release for border points. The tools that pick a weather authority by country remembered one country for an area about 1 km across, so near a border a point could be sent to the neighbouring country's alerts. Each point now gets its own country.

### Fixed

- **The country lookup answers for the point you asked about.** `get_alerts`, `get_river_conditions`, `get_wildfire_info` and `get_weather_summary` look up the country of a coordinate to pick the right authority. That lookup cached its answer for an area about 1 km across, so the first point asked in that area decided the country for every point in it, for as long as the server ran. Near a border, a second point could be routed to the neighbouring country's feed, and two sessions could route the same point differently. For example, in Baarle on the Belgian–Dutch border, 51.4380, 4.9280 is in Belgium and 51.4390, 4.9310 is in the Netherlands; whichever was asked first decided both. The lookup now asks about, and caches, the point itself, rounded to 4 decimal places (about 11 m), and sends Nominatim no more precision than that. A saved or geocoded location that supplies a usable country code skips the reverse lookup. (`src/services/nominatim.ts`)

## [1.61.3] - 2026-12-04

A fix-only release for `get_river_conditions`. Its tool schema declared one 50 km search radius default, but the Great Britain and Canada paths default to 25 km. A client that fills in declared defaults therefore searched twice the intended area outside the US. The schema now declares no single default, so each path applies its own.

### Fixed

- **`get_river_conditions` no longer declares a single 50 km radius default.** The tool's schema said `radius` defaults to 50, but only the US gauge path does; Great Britain and Canada default to 25 km. A client that fills in declared defaults sent 50, so a Great Britain or Canada request searched twice the radius and listed more gauges than asked for. The schema now declares no default and its description lists all three. A call with or without `radius` is answered as before. (`src/server/weatherServer.ts`)

## [1.61.2] - 2026-12-04

A fix-only release for `get_historical_weather`. Before it, a request for many years of daily data was sent upstream and could return megabytes of text, and a date the archive cannot answer came back as an upstream error or a misleading format error. Now the tool states its limits up front: one call covers at most 366 days, starting no earlier than 1940-01-01. Each refusal says which limit it hit, before any lookup is made.

### Changed

- **`get_historical_weather` refuses a range it cannot answer, and says why.** A range longer than 366 days, both dates included, was sent to Open-Meteo. A multi-year range could render megabytes of text and used up the archive's rate budget. It is now refused before any request, with a message that asks for one call per year. A start before 1940-01-01 was sent to Open-Meteo and came back as `Open-Meteo API Error`, and a year below 1000 was called a format error. Both now say the date is before 1940-01-01, the earliest date the tool covers. A date in `YYYY-MM-DD` form that names no real day, such as `2024-02-30`, now says "not a valid YYYY-MM-DD calendar date" instead of calling the format wrong. Every date is checked before a `city_name` is looked up, so a bad date costs no geocoder lookup and a geocoder failure cannot hide it. (`src/utils/validation.ts`, `src/config/displayThresholds.ts`, `src/handlers/historicalWeatherHandler.ts`, `src/server/weatherServer.ts`)

## [1.61.1] - 2026-12-04

A fix-only release. Errors are now clearer. A refused input value is quoted as you sent it, never reworded as a network failure. A national CAP feed that cannot be read names its publisher. A G-AIRMET answer read early in a new cycle keeps the sentence that says so. `get_weather_summary` also stops asking NOAA for alerts at points the country lookup places in another country.

### Fixed

- **A national CAP feed failure names the publisher.** When a national CAP alert feed (India, the Philippines, Indonesia, Mexico, Colombia, Saudi Arabia, New Zealand, Brazil, Argentina) returned an index the server could not read, `get_alerts` said only "Alert feed index has an unexpected shape" (or an XML message about a "CAP document"), without saying which feed. It now names the publisher, for example "PAGASA-DOST alert feed index has an unexpected shape", and an oversized index reads as the same "response too large" message as an oversized download. (`src/services/nationalCap.ts`)
- **`get_weather_summary` no longer asks NOAA for alerts at a point the country lookup places outside the US.** For coordinates inside the US bounding box but in another country, such as northern Mexico or Toronto, the summary's life-threatening-alert check asked NOAA anyway. NOAA refused, and the server logged a false security warning on every call. The summary now starts its country lookup before that check, waits for it for a moment, and skips NOAA when the lookup names another country. If the lookup is slow or fails, the check runs as before. The alerts section uses the same lookup, so the summary still makes one country lookup. `get_forecast` and `get_current_conditions` on coordinate input are unchanged. (`src/handlers/weatherSummaryHandler.ts`)
- **A G-AIRMET answer read before the first snapshot of a new cycle still says so when an hour is missing.** When no G-AIRMET snapshot was valid yet and `get_aviation_weather` read the next one, a failed or empty forecast hour (or an advisory with no forecast hour) dropped the sentence `No G-AIRMET snapshot is valid yet. The next one is valid <time>, and this part reads that one.`, so the listed areas showed a future `Snapshot valid` time with nothing saying they were a forecast for later. The sentence now stays when the next snapshot was read, followed by the line for the missing hour. When the request for the next snapshot itself failed, the part opens with `No G-AIRMET snapshot is valid yet.` and the failed-hour line names that snapshot and still says this is not an all-clear. (`src/utils/aviationHazards.ts`, `src/handlers/aviationWeatherHandler.ts`)
- **A refused value is quoted as you sent it.** When a tool refused an input value (`source`, `start_date` / `end_date`, `granularity`, `detail`, `station`, `units` and the other unit settings, the imagery `type`, a saved `location_name` or `alias`, a `city_name` with no match, a summary `include` entry), the error quoted the value in full, so a long value made a long error and a line break in it broke the message across lines. A value that contained `ETIMEDOUT`, `ECONNREFUSED` or `ENOTFOUND` was reworded as a network failure: `source: "ETIMEDOUT"` answered `Invalid source "Connection timed out"`. The value is now quoted as sent, at most 64 characters (then `…`), on one line with control characters shown as escapes, and never reworded. A summary `include` entry that is not a string, or a unit setting that cannot be read as text, is named by its type instead of failing with an internal error. (`src/utils/validation.ts`, `src/errors/ApiError.ts`, `src/utils/locationResolver.ts`, `src/services/geocoding.ts`, `src/utils/unitPreferences.ts`, `src/handlers/weatherSummaryHandler.ts`, `src/handlers/savedLocationsHandler.ts`, `src/handlers/weatherImageryHandler.ts`)

## [1.61.0] - 2026-12-04

### Added

- **Argentina alerts from the national weather service.** `get_alerts` answered "not yet available" for Argentina unless a Google Weather key was set. It now reads SMN's public CAP feed (Servicio Meteorológico Nacional) with no key and shows a warning only when the alert's own polygon contains your point. Alert text is Spanish, shown as SMN published it. Every response cites the source (CC BY 4.0). A keyed install no longer sends Argentine points to Google. SMN lists its heat-wave warnings under a plain `http` address on SMN's own host; they are fetched over `https` there. No other address is upgraded and no redirect is followed. (`src/services/nationalCap.ts`, `src/utils/capParse.ts`)

### Fixed

- **A national CAP warning listed twice in a feed counts once.** When a feed lists the same CAP message (same sender, identifier and sent time) under two entries, `get_alerts` merges them into one warning with every area either copy names, instead of reporting two warnings for one.
- **Accented letters sent as character references now display.** A national CAP feed that writes a letter as a numeric reference (`&#xE1;` for á) showed the reference itself; such references are now decoded. Invalid references stay as written. (`src/utils/capParse.ts`)

## [1.60.5] - 2026-12-04

### Fixed

- **`get_weather_summary` routes alerts by a saved or geocoded location's country, as `get_alerts` does.** The summary's alerts section looked up the country again from the coordinates and used the saved country only when that lookup failed. When the lookup answered "no country" without failing, a saved point in Colombia, Saudi Arabia, New Zealand, Brazil, Indonesia, Japan or Europe went to the Google fallback or the not-covered sentence instead of its national service. The summary now uses the known country first, so both tools use the same alert provider for the same location, with one lookup fewer. Coordinates-only requests are unchanged. A saved location whose country code is blank (a hand-edited file) is now treated as having no country in both tools, so its alerts are routed from the coordinates rather than reported as not covered.

## [1.60.4] - 2026-12-04

### Changed

- **Alert titles no longer render as headings.** In `get_alerts` and `get_weather_summary`, each alert's title line and the rule under it are now separated by a blank line, on every path that renders an alert: NOAA, MeteoAlarm, the national CAP feeds, GeoMet and the Google fallback. The US "no active weather alerts" answer gets the same blank line before its footer. A Markdown client showed these lines as second-level headings with no rule; it now shows a bold title and a rule. The words are unchanged.

## [1.60.3] - 2026-12-04

### Fixed

- **Indonesia alerts no longer mistake a broken BMKG index for "no active warnings".** An index with an error element in its channel, or a channel with no warnings that lacks BMKG's own title and link, now answers with the unexpected-shape error in `get_alerts` (and "alerts (unavailable)" in `get_weather_summary`), never an all-clear. An entry that cannot be read is counted in the "could not be loaded" note. A normal BMKG index renders as before. The Philippines and India keep their current rule until their quiet feeds can be observed.

## [1.60.2] - 2026-12-03

### Fixed

- **A Canadian or Google alert with a malformed field still shows.** When an Environment Canada alert's type, or a Google alert's safety recommendations, arrived with an unexpected data type, the whole `get_alerts` answer (and the summary's alerts section) failed with an error. The alert now renders without that one field. A saved location whose country code is blank now reads "Weather alerts are not yet available for this location." instead of ending in "for .".
- **Saved-location examples stay copyable for any alias.** An alias containing a backtick, a quote or a backslash could break the usage-example code blocks and headings in `save_location`, `list_saved_locations`, `get_saved_location` and `remove_saved_location`. Such an alias now appears in the examples as a quoted literal you can paste back as is, inside a block it cannot close, and its heading stays on one line. Aliases made of ordinary characters render exactly as before. A key edited by hand into a form no tool call can name (capital letters, or spaces around it) no longer gets a copyable call: before, the suggested `remove_saved_location` call could remove a different entry with the lowercase name.

### Changed

- **`save_location` refuses an alias containing a control, zero-width or bidirectional character** (a newline, a tab, an invisible or direction-changing character). Such an alias cannot be typed back reliably. Backticks and quotes are still allowed, and an alias already in your saved-locations file keeps working everywhere, including for removal.

## [1.60.1] - 2026-12-03

### Fixed

- **India alerts work again.** SACHET now serves its national alert index as an HTML page instead of RSS, and every India `get_alerts` call answered with an unexpected-shape error (a closed failure, never an all-clear). The server now reads either form. From the HTML page it takes only links to SACHET's own CAP documents, each with its published time. A page that does not look like SACHET's, or that lists nothing, still fails closed. Entries it cannot read are counted in the "could not be read" note. Markup inside an HTML comment or a script or style block is never read as part of the list.

## [1.60.0] - 2026-12-03

Outside the US, `get_marine_conditions` said nothing about the tide or the water temperature. NOAA tide tables and buoys cover US coasts only, so a boater off Sydney, Lisbon or Cape Town got waves, swell and currents, but no idea when the water would be high or low. Open-Meteo Marine publishes a modelled sea level and sea surface temperature worldwide, with no key, and this release adds them as a clearly labelled section.

### Added

- **`get_marine_conditions` shows modelled tide windows and sea surface temperature worldwide, with no key.** A new section, `## 🌊 Modelled Tide and Sea Temperature`, comes after the report on every coast the model covers. It is labelled modelled, from Copernicus Marine Service ocean models (about 8 km), and not for navigation. It shows:
  - the modelled sea surface temperature (within about 0.4 °C of NOAA buoys in a check against 54 of them);
  - the highs and lows of the next 48 hours, each as an **hour window** in local time, for example `High: Thu Dec 3, between 2:00 PM and 3:00 PM HST, +0.45 m (+1.5 ft)`.
- **Where the tide is small, one line says so.** When the whole modelled range over the next 48 hours is under 0.20 m (the Baltic, much of the Mediterranean), the section gives the range and lists no highs or lows.

What this does not do, on purpose:

- **No clock times.** The model's hourly values run 30 to 42 minutes early against NOAA predictions on open coasts, so each high or low is shown as the hour it falls in. In a live check at Honolulu, 7 of 8 official times fell inside their window and the eighth 14 minutes after it.
- **No depths.** Heights are against global mean sea level, not chart datum, and the section says local mean sea level can differ by about half a metre. Use them to compare one tide with the next.
- **No trust in enclosed water.** In straits, sounds, estuaries and behind islands the modelled times were 1.5 to 4 hours off where measured, and every list ends with a line saying so.
- **No second tide table beside NOAA's.** Where the observed section already lists official NOAA predictions, the modelled list is left out and only the sea temperature shows.
- **No section where the model has no water.** The Great Lakes, inland points, up-river ports and parts of Puget Sound get no section; its absence says nothing about the tide.
- **No effect on the rest of the report.** The section is one extra request with no retry. If it fails, the section is left out and everything above it is unchanged. `get_weather_summary` does not show it.

## [1.59.0] - 2026-12-03

River conditions in Canada came from a source that could not answer. Toronto, Vancouver and the rest of the southern border belt went to NOAA's US gauge network, which answered that it does not gauge there; the rest of Canada got modeled discharge only. Environment and Climate Change Canada (ECCC) publishes observed water levels and discharge from its hydrometric stations every five minutes, with no key, and this change reads them directly.

### Added

- **`get_river_conditions` reads ECCC hydrometric stations in Canada, with no key.** For each of the nearest stations (5, or 25 with `detail: "full"`), the report shows the latest observed water level and discharge, how old the reading is, and ECCC's qualifier (for example ice) when it publishes one. A reading older than 3 hours is labelled stale. A value the station does not publish reads "not reported", never 0. Each level is labelled as a height above the station's own datum, not a water depth, because at some stations it is an elevation above sea level. The default search radius is 25 km. Every response carries the attribution ECCC's Data Server End-use Licence requires. If ECCC cannot be reached, the tool returns an error, never an empty station list. (`src/services/ecccHydrometric.ts`, `src/utils/ecccGauges.ts`, `src/handlers/riverConditionsHandler.ts`)
- **`source: "eccc"`** asks for ECCC stations anywhere. Where no station is within the radius, the report says so and says that this is not an all-clear, and it names `source: "openmeteo"` for modeled discharge.

What this does not do, on purpose:

- **No flood bands.** ECCC publishes readings but no flood thresholds, so the report shows no flood category, says so in one line, and points you to your provincial river forecast centre for flood status.
- **No forecast.** These are observed readings only. Use `source: "openmeteo"` for a modeled forecast.
- **No cross-fallback when you force a source.** `source: "noaa"` in Toronto still returns NOAA's "not covered here" disclosure and never answers from ECCC; `source: "eccc"` never answers from another network.

### Changed

- **A point in Canada now routes to ECCC on `source: "auto"`.** The point must be inside a Canada routing box and its country must resolve to Canada, from a saved location's country code or a reverse-geocode lookup. Detroit, Buffalo and Seattle keep NOAA. A point whose country cannot be resolved keeps the path it had before. A point in the northern US now makes one reverse-geocode request (cached) to confirm its country on this tool; if that request takes longer than 3 seconds, the point keeps the path it had before, so a slow lookup never delays a US gauge answer.

## [1.58.0] - 2026-12-03

Official weather warnings for Brazil were not available without a key: a point in Brazil answered "not yet available", or, with a Google key, came from Google. Brazil's national weather institute, INMET, publishes its warnings as an open CAP feed, and this release reads that feed directly.

### Added

- **`get_alerts` covers Brazil (INMET) from its public CAP feed, with no key**, and so does the alerts section of `get_weather_summary`. A warning is shown only when the alert's own polygon contains the point. Alert text is Portuguese, shown as INMET published it, with no translation, and every response names the source once, as INMET's terms ask (reproduction permitted with the source cited). INMET's index keeps about ten days of history, so entries older than 7 days are not fetched. A keyed install no longer sends points in Brazil to Google. (`src/services/nationalCap.ts`)

### Fixed

- **A Mexico alert index whose entries had all aged out was read as "no warnings" even when it carried no feed metadata**, so a maintenance page that kept one stale entry could show a nationwide all-clear. It now reports the feed as unavailable. A normal quiet Mexico feed is unchanged. (`src/utils/capParse.ts`)

## [1.57.0] - 2026-12-03

Official weather warnings for Colombia, Saudi Arabia and New Zealand were not available without a key: a point in one of these countries answered "not yet available", or, with a Google key, came from Google. Each country's national weather service publishes its warnings as an open CAP feed, and this release reads those feeds directly. It also fixes a matching error for alert polygons that cross the 180th meridian.

### Added

- **`get_alerts` covers Colombia (IDEAM), Saudi Arabia (NCM) and New Zealand (MetService) from their public CAP feeds (CC BY 4.0), with no key**, and so does the alerts section of `get_weather_summary`. A warning is shown only when the alert's own polygon contains the point. Colombian alerts show IDEAM's English text. A keyed install no longer sends points in these countries to Google. IDEAM's alert documents are large, so each feed now bounds its own document size and how many documents it loads at once, and each of these three feeds refuses an index whose shape is not the one its publisher uses. (`src/services/nationalCap.ts`, `src/utils/capParse.ts`)

### Fixed

- **A CAP alert polygon that crosses 180 degrees longitude was matched wrongly**: a point outside the alert could match, and a point inside it could miss. It is now matched correctly for every national CAP feed. (`src/utils/pointInPolygon.ts`)

## [1.56.0] - 2026-12-03

Mexico's official weather warnings were not available without a key: a point in Mexico answered "not yet available", or, with a Google key, came from Google. Mexico's national weather service (SMN, part of CONAGUA) publishes its warnings as an open CAP feed, and this release reads it directly, so 130 million people gain keyless official alerts matched to the exact warning area.

### Added

- **`get_alerts` covers Mexico from SMN-CONAGUA's public CAP feed (CC BY 4.0), with no key**, and so does the alerts section of `get_weather_summary`. A warning is shown only when the alert's own polygon contains the point, and its text appears in Spanish exactly as SMN-CONAGUA published it. A keyed install no longer sends Mexican points to Google, and a saved location marked Mexico is answered from SMN-CONAGUA even when its reverse lookup fails. The national CAP layer gains a per-feed age window: an index entry older than 7 days is dropped before the 200-entry cap, because SMN's index keeps every entry since July out of date order, and that feed's notice says "first 200 entries within the index window". (`src/services/nationalCap.ts`, `src/utils/capParse.ts`)

## [1.55.0] - 2026-12-03

Three inputs used to be read loosely, and each answered a different question than the one asked, with no error. A mistyped `source` fell through to another source (and in `get_river_conditions` and `get_wildfire_info`, to another authority). A `get_historical_weather` date was read by whatever the JavaScript date parser made of it, so `2024-02-30` rolled over to March 1. A single coordinate, or a coordinate sent as a string, was skipped, and the call answered for `location_name`, `city_name` or the server's default location. Each is now refused, before any request, with a message that says what to send.

### Changed

- **An unknown `source` is refused, and the error lists the valid values**, on `get_forecast`, `get_current_conditions`, `get_river_conditions` and `get_wildfire_info`, as `get_weather_summary` already did. For example `Invalid source "nooa". Valid sources for get_forecast: auto, noaa, openmeteo.` The match is exact: a wrong-case value is refused. An empty string or `null` is refused too, and `source: ""` used to mean `auto`. Valid input, including no `source` at all, answers byte for byte as before.
- **`get_historical_weather` accepts `start_date` and `end_date` as `YYYY-MM-DD` only, and only a real calendar date.** An ISO 8601 datetime such as `2024-07-04T00:00:00Z`, any other form, and an impossible date such as `2024-02-30` are refused with `Invalid start_date: "2024-02-30" is not a valid date format; use YYYY-MM-DD (for example 2024-07-04).` A client that sent a datetime must send the date part alone. The tool schema's two date descriptions now say this.
- **A partial or non-numeric coordinate pair is refused instead of answering for another place.** `latitude` and `longitude` must both be numbers. One alone, or a quoted number such as `"47.6"`, now returns `Invalid coordinates: latitude and longitude must both be numbers (received latitude: string, longitude: string).` It no longer falls back to `location_name`, `city_name` or `WEATHER_DEFAULT_LOCATION`. A client that sent a string coordinate must send a number. A call with neither coordinate resolves as before. (`src/utils/validation.ts`, `src/utils/locationResolver.ts`, `src/handlers/`)

## [1.54.18] - 2026-12-03

`get_aviation_weather` reports each G-AIRMET forecast hour that fails to arrive, but it named that hour only as an offset (`forecast hour +3`) from a forecast cycle the reply never shows. The line now also names that hour's snapshot time in the forecast cycle the other hours answered, in the same form as a matched advisory's snapshot time.

### Changed

- **A G-AIRMET forecast hour that could not be retrieved now names its snapshot time in the forecast cycle the other hours answered**, for example `G-AIRMET snapshot valid 2026-12-03 06:00Z (forecast hour +3) could not be retrieved …`, so you can see which part of a flight window is unverified. The forecast hour stays in the line. The line gives the forecast hour alone, as before, when the hours that answered do not fix one forecast cycle, when that cycle may already have been replaced (it is 5 h 30 min old or more, so the failed request may have been for the next cycle), or when the feed is over the evaluation limit. The line still ends "This is not an all-clear." (`src/utils/aviationHazards.ts`, `src/handlers/aviationWeatherHandler.ts`)

## [1.54.17] - 2026-12-03

`get_alerts` shows each agency's warning text exactly as issued. Until now that text was rendered as live Markdown, so a feed whose text held a heading or a line rule could make structure that looked like the server's own. A warning could then appear to end in a server "✅ All clear" line. Agency text now stays inside the alert it belongs to, in every alert source, in the alert section of `get_weather_summary`, and in the location headers of every tool.

### Security

- **Alert text from an upstream feed can no longer render as a heading or as an all-clear line that looks like the server's own.** An alert's description and instructions appear verbatim inside a code block, so nothing in them can close the block or start a heading. Every other agency field (event, headline, area, sender, severity, links, issue times) stays on one line, with control and invisible direction-changing characters removed. This applies to NOAA, MeteoAlarm, Environment Canada, the India, Philippines and Indonesia feeds, JMA and the Google Weather fallback. (`src/utils/upstreamText.ts`, `src/handlers/alertsHandler.ts`)
- **A place name can no longer break out of the `**Location:**` header or the `get_space_weather` "Aurora at" heading.** A name holding a line break renders on one line. (`src/utils/locationResolver.ts`, `src/handlers/spaceWeatherHandler.ts`)

### Changed

- **Alert descriptions and instructions are now shown in a code block.** The text inside is unchanged, character for character; only the block around it is new. Some chat clients do not wrap code blocks, so a long single-line description may scroll sideways. Google Weather instructions, which were a bulleted list, are now one block with one instruction per line.
- **NOAA alert headlines carry a `Headline:` label**, as the other sources' already did, and **Google safety recommendations carry a `Recommendation:` label.** Text that follows a bare bullet can still form a heading or a rule, so the label is what keeps it on its line.
- **An alert field that is blank, or holds only invisible characters, now omits its line** instead of printing an empty block or `undefined`.
- **Not changed:** the server does not filter or flag alert text that reads like an instruction to an AI ("ignore previous instructions…"). It is agency text, shown verbatim inside its block and attributed to its source, and a client should treat tool output as data. Emphasis markers inside a one-line field (a stray `**`) can still make the rest of that line bold; removing them would change the agency's text.

## [1.54.16] - 2026-12-02

`get_alerts` reads the official warning feeds of India, the Philippines and Indonesia, and gives each refresh 40 seconds. When a feed failed late in that time, the server stopped retrying even when there was still time for another try, so you got an error where the alerts would have arrived. It now retries whenever the retry can still start in time.

### Fixed

- **An India, Philippines or Indonesia alert feed (NDMA SACHET, PAGASA-DOST, BMKG) that fails late in a refresh now gets its next retry when that retry can still start before the feed's 40-second limit.** Before, a retry was skipped whenever less than 5 seconds would be left, so a feed that would have answered on the next try came back as an error. A retry that loads the feed late may leave some alerts unread, and those are disclosed; a partial list read on such a late retry is not kept, so the next request reads the feed again. A feed that still does not load is an error, never "no alerts". (`src/services/nationalCap.ts`)

## [1.54.15] - 2026-12-02

`get_aviation_weather` reads G-AIRMETs from three forecast hours, and when one of them failed to arrive, the whole G-AIRMET part said it could not be retrieved, even though the other two hours had answered. Now the hours that answered are still checked against your point, and only the missing hour is reported.

### Fixed

- **One G-AIRMET forecast hour that the Aviation Weather Center fails to send no longer hides the other two.** The hours that answered are still checked against your point, and the failed hour gets its own *not an all-clear* line, also when the missing hour is the current one (the feed is not then called out of date). The G-AIRMET part fails as a whole only when all three hours fail. A hazard feed that answers with no body now reads `AviationWeather API returned an empty response` rather than "an unexpected response". (`src/services/aviationWeather.ts`, `src/utils/aviationHazards.ts`, `src/handlers/aviationWeatherHandler.ts`)

## [1.54.14] - 2026-12-02

When a weather service failed late in a call, the server still waited out a retry it no longer had time to make, then reported a timeout. You waited for the full time limit and read "timed out" when the service had actually answered with an error. The server now skips a retry the remaining time cannot fit and answers at once.

### Fixed

- **Near the end of a slow tool call, a failed request now reports the service's error at once.** It no longer waits for a retry it had no time to make and then reports a timeout. NOAA's message is the same for both causes, so there you get the same answer, sooner. Earlier in a call, retries happen exactly as before. This covers NOAA, Open-Meteo (climate normals included), the GeoMet, MeteoAlarm and national alert feeds, and aviation weather. On `get_forecast` with `source: "auto"`, a skipped NOAA or Open-Meteo retry still hands off to MET Norway. A place-name lookup queued behind the rate limit past the call's time limit now fails at once, frees its place in the queue, and moves on to the next lookup service. (`src/utils/toolBudget.ts`, `src/utils/requestSpacer.ts`, `src/services/noaa.ts`, `src/services/openmeteo.ts`, `src/services/geomet.ts`, `src/services/meteoalarm.ts`, `src/services/nationalCap.ts`, `src/services/aviationWeather.ts`, `src/services/nominatim.ts`, `src/handlers/forecastHandler.ts`)

## [1.54.13] - 2026-12-02

When NOAA or Open-Meteo was slow, the forecast stopped waiting for it 8 seconds before the tool's time limit and asked MET Norway instead. A forecast that would have arrived in those last seconds was thrown away. If MET Norway was also down, you got an error although a good forecast was on its way. Now MET Norway starts beside the slow source at that point, and whichever forecast arrives first is shown.

### Fixed

- **A forecast that NOAA or Open-Meteo answers only in the last seconds of the tool's time budget is no longer cut.** On `get_forecast` with `source: "auto"` (and the forecast section of `get_weather_summary`), MET Norway now starts beside the slow forecast 8 seconds before the budget ends, and the first forecast wins, so a late NOAA or Open-Meteo forecast is served again when MET Norway is down. A forced `source` never falls back, as before. (`src/handlers/forecastHandler.ts`, `src/utils/toolBudget.ts`)

### Changed

- **A NOAA or Open-Meteo failure in the last 8 seconds now waits on MET Norway.** Earlier in the call such a failure is handled exactly as before. Inside the last 8 seconds the server waits for MET Norway and shows its forecast with a note, or shows the original error if MET Norway also fails. The note and the server log say the source "did not answer in time", including when it failed rather than ran slow. (`src/handlers/forecastHandler.ts`)

## [1.54.12] - 2026-12-02

When NOAA recognised a US location but its list of nearby weather stations then failed, current conditions and recent history told you NOAA does not cover the location, which was false. They still answer from Open-Meteo, and the note now says NOAA could not provide its observations.

### Fixed

- **A NOAA station-list failure no longer says NOAA does not cover the location.** When NOAA resolves a US point but its list of nearby stations then fails with a 404 or other 4xx, `get_current_conditions` (and the current section of `get_weather_summary`) and `get_historical_weather` still fall back to Open-Meteo, and the note now says NOAA could not provide its current observations (or, on `get_historical_weather`, its observations) for this location, instead of saying NOAA does not cover the location. A point NOAA does not cover, such as Toronto, keeps the old note. (`src/services/noaa.ts`, `src/handlers/currentConditionsHandler.ts`)

## [1.54.11] - 2026-12-02

A maintenance release. Nothing the server returns changes. One test of the space-weather tool could time out when the whole suite ran on a busy machine, because it was the first to load the server; the server is now loaded before that test starts.

### Changed

- **The space-weather dispatch test no longer times out under load.** Its first case paid the one-time cost of loading the whole server inside its 5-second limit, and on a busy machine (seen on Node 24 and 26) that ran over. The server now loads once before the cases run, under a longer setup limit; no assertion and no test limit changed. This affects only people running the project's tests.

## [1.54.10] - 2026-12-02

A maintenance release. Nothing the server returns changes. Automated dependency updates had been breaking the build by locking a development preview of the TypeScript compiler; they now leave the compiler for a person to update.

### Changed

- **Automated dependency updates no longer touch the build compiler.** The project builds with TypeScript 7 through an npm alias, and the update bot read the alias as a separate package and locked a nightly build that a clean install then rejected. The bot now ignores that alias; it is updated by hand. This affects only people building the project from source.

## [1.54.9] - 2026-12-02

With `include_normals`, a US point's daily temperature records sit under a `## 📊 Climate Context` heading. When every normals value was unusable and left out, the heading disappeared with them, and the records line fell under whatever section came before it, such as the winter-weather block. The records line now keeps its own heading.

### Fixed

- **The US records line keeps its `Climate Context` heading when the normals above it could not be shown.** With `include_normals`, a US point's daily records line sits under the `## 📊 Climate Context` heading, below the normals. When every normals line was left out, the heading went with them, and the records line appeared under whatever section came before it. The heading now stays whenever the records line is shown, on `get_forecast` (NOAA and Open-Meteo) and `get_current_conditions` (NOAA, Open-Meteo and METAR). Output with normals present is unchanged. (`src/utils/normals.ts`, `src/handlers/forecastHandler.ts`, `src/handlers/currentConditionsHandler.ts`)

## [1.54.8] - 2026-12-02

Under metric units, NOAA's snowfall, ice and snow-depth lines still printed inches, beside a forecast that was otherwise in centimetres and millimetres. They now follow the precipitation unit. A malformed NOAA snowfall or ice series could also erase the healthy line beside it; each series is now checked on its own. This release also picks up a fix for a denial-of-service advisory in the XML parser that reads the XML warning feeds behind `get_alerts`.

### Changed

- **The NOAA winter-weather lines now follow the precipitation unit.** The `## ❄️ Winter Weather` lines of `get_forecast` (`**Snowfall Forecast:**`, `**Ice Accumulation:**`) and `get_current_conditions` (`**Snow Depth:**`), and the same lines in `get_weather_summary`, always printed inches. Under `WEATHER_UNITS=metric`, `units: "metric"` or `precipitation_unit: "mm"`, they now print snow in cm and ice in mm, with one decimal (for example `**Snowfall Forecast:** 12.8 cm`), computed from the unrounded amount rather than from the rounded inches. Which lines appear does not depend on the unit. Imperial output is unchanged. A NOAA snowfall or ice series in a unit other than millimetres, or with no unit, now omits its line and logs a warning, rather than printing a guessed amount. A malformed snowfall or ice series (no list of values, or a non-numeric sample) is now skipped on its own, so it no longer erases a valid line beside it or prints an impossible total. (`src/utils/snow.ts`, `src/handlers/forecastHandler.ts`, `src/handlers/currentConditionsHandler.ts`)

### Security

- **The `fast-xml-parser` package the server ships with is updated to 5.12.1** (advisory GHSA-7cfw-w2rf-f3jc: a crafted attribute in an XML document could make the validator spend excessive time). It reads the XML warning feeds behind `get_alerts` for India, the Philippines, Indonesia and Japan. The same update moves `axios`, `dotenv` and `jose` to their latest patch releases.

## [1.54.7] - 2026-12-02

Two forecast fallbacks gave the wrong answer at the edges. When NOAA and then Open-Meteo were slow, a forecast could run out of time before MET Norway was even asked, and return an error that MET Norway could have answered in under a second. And when NOAA covered a place but its forecast or observations request failed, the fallback note said NOAA did not cover the location. This release keeps the last part of the forecast's time for MET Norway and makes the note say what actually happened. The npm package is now published from the exact tarball that the release checks install and start.

### Fixed

- **A forecast whose earlier steps run long now falls back to MET Norway instead of timing out.** On `auto`, when NOAA turns a point away (or Open-Meteo's own retries run long) and Open-Meteo then stops responding, the forecast used to wait until the tool's time budget was spent, and MET Norway had no time left to answer. The cascade now ends its NOAA and Open-Meteo attempts 8 seconds before that budget, so MET Norway gets the last part of it when time remains for the forecast section (at least about 4 seconds even after a retry pause). A NOAA forecast that is still loading when that slice starts is answered by MET Norway too, with the note `NOAA did not answer in time; showing MET Norway model data instead.` The same applies to the forecast section of `get_weather_summary`, but the reserve does not share time out across its sections: an earlier section can spend the budget first. If MET Norway also fails, you see the NOAA or Open-Meteo error, as before. Every forecast that NOAA or Open-Meteo answers before those last seconds is unchanged; one that would only have answered inside them is now cut, so if MET Norway is down at the same moment, the call returns an error where it used to answer late. (`src/utils/toolBudget.ts`, `src/handlers/forecastHandler.ts`)
- **A NOAA forecast or observations failure no longer says NOAA does not cover the location.** When NOAA resolves a point but its forecast request (daily or hourly) then fails with a 404 or other 4xx, `get_forecast` (and the forecast section of `get_weather_summary`) still falls back to Open-Meteo, or to MET Norway when Open-Meteo is also not responding, and the note now says NOAA could not provide its forecast for this location. When the same happens to the recent-observations request of `get_historical_weather`, it still falls back to the Open-Meteo archive, and the note now says NOAA could not provide its observations. A point NOAA does not cover, such as Toronto, keeps the old note on both tools. (`src/services/noaa.ts`, `src/utils/noaaProductFailure.ts`, `src/handlers/forecastHandler.ts`, `src/handlers/historicalWeatherHandler.ts`)

## [1.54.6] - 2026-12-02

On Node 26, a server configured with an HTTPS proxy stopped as soon as it made a request to an upstream addressed by an IP address rather than a host name, because Node 26 no longer accepts an IP address as the TLS server name that the proxy tunnel passed it. This release fixes the tunnel without weakening the certificate check, and puts Node 26 back into the tested versions. Every upstream the server ships with is addressed by host name, so a default install was not affected.

### Fixed

- **An HTTPS request through a proxy to an IP-address origin no longer crashes the server on Node 26.** When a proxy is configured and an upstream is addressed by an IPv4 or IPv6 address rather than a host name, Node 26 refused the TLS connection inside the tunnel and the error stopped the server. The tunnel now opens that connection without a server name and still checks the origin's certificate against the IP address, so a certificate that does not name the address is refused, as on Node 22 and 24. A failure in that step now reaches the calling tool as a request error instead of stopping the server. CI now tests Node 26 as well.

## [1.54.5] - 2026-12-02

A composited map (`composite: true` on `get_weather_imagery`) could keep failing for up to a day after NASA's tile service sent one damaged map tile, because the damaged tile was cached and reused. A satellite composite also hid every kind of outline failure behind an image without coastlines, including failures that mean something is wrong on our side. This release stops caching damaged tiles and gives the satellite composite the same outline rule as the radar composite.

### Fixed

- **A damaged GIBS map tile is no longer kept and reused.** A GIBS tile that arrived damaged but still looked like a PNG could be cached, for up to a day for a base-map or outline tile, and every composite that needed it failed until the cache entry expired. Each tile is now checked before it is cached, and the next composite request fetches a damaged one again.

### Changed

- **A satellite composite now leaves its outlines out only when NASA's tile service fails.** On a covered satellite request, the coastline and border outlines are left out only for an upstream failure (a server error, a timeout or a failed connection), as on the radar composite. Any other outline failure, such as a rejected request or a tile that cannot be read, now returns the URL-based text with the "Composite map unavailable" note instead of an image without outlines. A point outside the GOES view still gets the no-coverage note.

## [1.54.4] - 2026-12-02

A converted value could render as `Infinity` when an upstream sent a corrupt number near the top of the numeric range, in several weather lines and the climate-normals section. Each of those places now leaves out the value it cannot show and keeps the rest. Real data renders exactly as before. This release also stops one log line from recording NCEI's own error text.

### Fixed

- **A huge but finite upstream value no longer prints `Infinity` after a unit conversion.** Some conversions multiply, so a corrupt value near the top of the number range could render as `Infinity` or `-Infinity` once shown in your units. Each affected place now leaves that one value out and keeps the rest. These are the frostbite and heat-stress lines in current conditions and the forecast; the station `Temperature:`, `Feels Like`, dew-point and 24-hour range values in current conditions (NOAA and METAR), where an unshowable temperature reads `N/A`; the SNOTEL snowpack values; the climate-normal lines and the US temperature records line under `include_normals`. A keyed NCEI normals station whose values cannot be rounded is skipped for the next station, or for the Open-Meteo normals. Real data renders exactly as before.
- **The NCEI climate-normals fallback warning no longer logs the upstream error text.** When NCEI failed and the normals fell back to Open-Meteo, the log line carried NCEI's own error message at every log level. It now carries the error class and, for a timeout or a connection failure, its code. The message appears only with `LOG_PII=true`.

## [1.54.3] - 2026-12-02

A forecast for a place just outside the US that sits inside the US routing box, such as Toronto or Vancouver, failed outright when Open-Meteo was down, even though MET Norway was there to answer it. This release sends those forecasts to MET Norway like every other forecast outside the US. It also updates a dependency that had a high security advisory.

### Fixed

- **A forecast for a point NOAA does not cover now reaches MET Norway when Open-Meteo is not responding.** On `auto`, a point inside the US routing box that NOAA rejects, such as Toronto or Vancouver, is answered by Open-Meteo. Since v1.30.0, MET Norway has answered a forecast when Open-Meteo fails with a rate limit, a server error, a timeout or a network failure, but not on this path: there, an Open-Meteo outage returned an error. Now MET Norway answers, and one note names both steps: `NOAA does not cover this location and Open-Meteo is not responding; showing MET Norway model data instead.` The same applies to the forecast section of `get_weather_summary`. If MET Norway also fails, you see the Open-Meteo error, as before. (`src/handlers/forecastHandler.ts`)

### Security

- **The `ws` package the server ships with is updated to 8.23.0** (high advisory GHSA-37g9-w4hg-h9qr: memory exhaustion through unbounded automatic pong responses). It comes in through `mqtt`, the optional dependency of the lightning tool. The server's only MQTT connection is to the Blitzortung broker, but the advisory failed the publish audit, and an install now resolves the fixed version.

## [1.54.2] - 2026-12-01

The US temperature records line (`include_normals`) trusted the shape of every value inside an ACIS answer. One unexpected value could drop the whole line, and one missing date could credit a station with records back to 1970. This release checks each value and skips only the bad ones.

### Fixed

- **US temperature records survive malformed nested data from ACIS.** The records line under `include_normals` comes from the NOAA Regional Climate Centers' ACIS service. A response with the right outer shape but a bad value inside it (a number where text belongs, a `null` station, a station list that is not a list) used to stop the parse with a JavaScript error. The records line was then dropped, and the log carried the engine's error text. Now a bad value is skipped: a bad day blanks only that day's high or low, a bad station is passed over for the next one, and a station list that is not a list is one fixed log message. A station whose date range started with a missing value could also be dated to 1970 and win over a station with a longer real record. That no longer happens. Valid ACIS data renders as before.

## [1.54.1] - 2026-12-01

When two tool calls asked for the same upstream data at the same moment, the second shared the first one's request — and with it the first call's deadline. A call that arrived with time to spare could be told the upstream timed out, and a call that arrived late could wait past its own deadline. This release also updates a dependency that had a critical security advisory.

### Fixed

- **A tool call that joins a request another call started no longer inherits that call's deadline.** The server sends one request when several calls need the same data (an alert feed, a forecast discussion, a station list, the space weather files and the rest). That shared request now runs on its own time budget, the full `max(API_TIMEOUT_MS, 55 s)`, from the moment it starts. Each call waits for it no longer than its own budget allows: a call with time left gets the answer, and a call whose budget runs out gets that service's own timed-out message at its own deadline, never later. A call alone behaves as before.
- **The alert feeds of India, the Philippines and Indonesia are no longer cut short by another call's late start.** Since v1.35.5 a feed refresh stopped when the tool budget of the call that started it ran out, and the short list was not cached. Now a refresh always runs to its own 40-second limit and is cached as before. A call whose own budget ends first still gets the alerts loaded so far, with the rest counted as could-not-be-loaded and the note that this is not an all-clear; before the feed's list has been read it gets the feed's timed-out message.

### Security

- **The `cross-spawn` package the server ships with is updated to 7.1.2** (critical advisory GHSA-ghv9-86vm-4v8m: command injection on Windows when a batch file is spawned). It comes in through the MCP SDK. The server itself never spawns a batch file, but the advisory failed the publish audit, and an install now resolves the fixed version.

## [1.54.0] - 2026-11-30

"Can I see the aurora tonight?" had no answer here: the server knew the clouds but nothing about the geomagnetic activity that makes an aurora. The new `get_space_weather` tool gives NOAA's space weather numbers for any point on Earth.

### Added

- **`get_space_weather`: geomagnetic activity and the aurora chance at a point.** Ask with coordinates, a saved location or a place name, as with any other tool. The answer has three sections, all from the NOAA Space Weather Prediction Center (SWPC). **Geomagnetic Activity Now** gives the planetary Kp index for the current 3-hour period, marked observed or estimated, and NOAA's geomagnetic storm scale (below G1, or G1 Minor to G5 Extreme). **3-Day Kp Outlook** gives the maximum predicted Kp for each complete UTC day after today, with NOAA's forecast storm scale for that day. **Aurora** gives the probability of aurora overhead at the nearest 1° cell of NOAA's OVATION model, with its valid time, and says whether it is dark at the point now (the Sun more than 12° below the horizon). The probability is for aurora overhead, not a promise that you will see one, and it does not include cloud cover: the answer says so and points to `get_current_conditions` for the clouds. Times are UTC. The tool works in both hemispheres. It is in the `full` and `all` presets (aliases `space_weather`, `aurora` and `kp`), not in `basic` or `standard`, and `get_weather_summary` does not include it.
- **A failed section says so, and is never shown as quiet.** Each section stands on its own. A section whose NOAA file could not be retrieved keeps its heading and says `Could not be retrieved (<reason>) — not an all-clear.`, and the other sections still answer. A Kp file with no current period, or a grid with no value at the point, is stated in words, never shown as 0. The answer is an error only when all three NOAA files failed.
- **No coordinate is sent to NOAA.** The three SWPC files are the same for every point. The server downloads them whole, caches the aurora grid for 5 minutes and the Kp and scales files for 15 minutes, and finds the point's cell itself.

### Changed

- **`check_service_status` lists the NOAA Space Weather Prediction Center among the upstreams it does not check.**

## [1.53.0] - 2026-11-30

The server said it ran on Node.js 18, which has not been true since v1.18.0 (August 2026), and nothing tested the package as npm ships it. It now states the version it actually needs, and every release is installed from its own packed archive and started before it is published.

### Changed

- **Node.js 22.7.0 or newer is required.** `package.json` said Node 18 and the README said 20, but the server cannot start on anything older than 22.7.0: an astronomy library it depends on needs the module detection Node 22.7 turned on by default (22.0.0 and 22.6.0 fail to start; 22.7.0 starts). Node 20 also reached end of life on 2026-04-30. npm only warns on an older Node; the server then fails to start.
- **Tested on Node 22 and 24.** Every change now runs the full test suite on Node 22 and 24. Node 26 runs the server, but HTTPS requests sent through a proxy (`HTTPS_PROXY`) do not work on it yet, so it is not yet a tested version.
- **Every release is smoke-tested as npm ships it.** Before publishing, the release installs the packed package into an empty project and checks that both `weather-mcp` (over stdio) and `weather-mcp-http` start. The release workflow's tools are pinned to exact versions.

## [1.52.9] - 2026-11-30

An internal release with no change to the published server code: the test suite's type checks got stricter.

### Changed

- **Internal: the test suite no longer uses untyped `any` casts.** Every cast in the tests now names the member it reaches, so a renamed or removed internal member fails the type check instead of silently making a test pass. No test changed what it checks, and nothing a user sees changes.

## [1.52.8] - 2026-11-30

A one-line privacy fix: when `get_marine_conditions` had to fall back from NOAA to Open-Meteo, the server's log could carry NOAA's error text, which may quote the requested location exactly.

### Security

- **The marine fallback warning no longer writes NOAA's rejection text to the default log.** When `get_marine_conditions` could not get NOAA's marine forecast and fell back to Open-Meteo, its warning carried NOAA's error message, which can quote the requested point at full precision. It now logs the error's type and code; the message and stack appear only with `LOG_PII=true`. The answer you get is unchanged.

## [1.52.7] - 2026-11-30

The US Drought Monitor line called every place a county, which reads oddly in Connecticut, Louisiana, Alaska, Puerto Rico and Virginia's independent cities. It now uses the right word, and it refuses a map row that contradicts itself.

### Fixed

- **The drought line names the right kind of area, and refuses a self-contradicting map row.** The `get_current_conditions` drought line called every unit a county, so Hartford, CT read "no drought or abnormal dryness in the county" for the Capitol Planning Region. It now names the unit by the kind US Drought Monitor reports: county, parish, borough, planning region, municipality, census area, city or municipio, and "area" for any other name. It also refuses a map row whose "none" and D0 shares do not add up to 100%, so a self-contradicting row is never shown as drought; the line is left out instead, as for any other refused answer.

## [1.52.6] - 2026-11-30

A radar map from `get_weather_imagery` with `composite: true` needs a handful of coastline-and-border tiles from NASA, and when that service had a bad moment, one failed tile threw the whole map away. The map now arrives without the outlines and says so.

### Fixed

- **A radar composite survives a coastline outage.** When any NASA GIBS coastline and border tile failed upstream (a server error, a timeout, a failed connection, or a tile whose download broke off part-way), `get_weather_imagery` with `composite: true` returned no image, only the note *Composite map unavailable for this request*, even though the radar frame and the land map were fine. It now returns the radar map over the base map without outlines, adds *Coastlines and borders are left out: the outline layer could not be retrieved.*, and does not cache that map, so the next request tries for the full one. A rejected or invalid outline tile and a failed base map still give the unavailable note, so a configuration mistake is never hidden. Satellite composites already behaved this way.

## [1.52.5] - 2026-11-30

A few computed figures could print `Infinity` or `NaN` if an upstream ever sent an absurdly large number. They now read as unavailable, the way missing data already did. Real data renders exactly as before.

### Fixed

- **Computed values no longer print `Infinity` or `NaN` from corrupt upstream numbers.** Several computed values checked their inputs but not their results, so a huge but finite input could overflow and print `Infinity` or `NaN`: degree-day totals, the seasonal temperature anomaly, the snowpack percentage of median, climate-normal averages and their departure line, model-comparison and ensemble spreads, and the wind chill and heat-stress estimates. Each now takes the path it already had for missing data: the line is left out, the value reads as unavailable, or a forecast day reads as having no spread to compare. A wind chill that cannot be computed on a windy reading is no longer shown as the air temperature "in calm air". Real data is unaffected.

## [1.52.4] - 2026-11-30

When a connection to NOAA or Open-Meteo timed out, the answer and the summary showed the network library's own text, including the address it was trying to reach. And the text those services send back with a rejected request, which can quote the requested location exactly, went to the log by default. Both are now fixed text or kept out of the default log.

### Fixed

- **A NOAA or Open-Meteo connection timeout now reads as "temporarily unavailable".** A connection to NOAA or Open-Meteo that timed out while it opened used to fail with `Request failed: ` followed by the network library's own text, which could name the peer address. It now gives the same "currently unavailable" message as a refused connection. It is still retried, and an `auto` forecast that goes to Open-Meteo first still falls back to MET Norway. Any other unrecognised network failure now gives fixed text naming the service (`Request failed before NOAA answered.`). An error answer with an empty body, or with an error field that is not text, no longer turns into an internal error.

### Security

- **Upstream rejection text no longer reaches the default log.** The text NOAA and Open-Meteo send back with a rejected request (Open-Meteo's `reason` on a 400, the National Weather Service's `detail` on a 4xx) can quote the requested point at full precision. It was written to the log at every `LOG_LEVEL`. It is now logged only with `LOG_PII=true`, in the error mappers' warnings and in the Open-Meteo fire-weather retry line. The error a tool returns is unchanged.

## [1.52.3] - 2026-11-30

When the US temperature-records service could not be reached or answered badly, the server's log could pick up text from that service, from the network library, or the weather station's id. The log line is now always fixed text.

### Security

- **Climate-record failures no longer copy upstream or network text into the log.** When the US temperature records behind `get_forecast`'s records line could not be fetched, the server logged the error message, and that message could carry text from the records service's error answer, the raw network-library message (which can name the peer address), or the weather station's id. Every such failure is now one fixed message: the HTTP status alone (`ACIS API returned status 500`), `ACIS request timed out`, `Unable to connect to ACIS API` (now also for a reset or a DNS failure), `ACIS request failed`, or `Malformed ACIS StnData response`. Nothing a user sees changes: the records line is still left out when the records cannot be read.

## [1.52.2] - 2026-11-30

An internal correction with no change to what any tool returns: a type that claimed NWS forecast-grid values are always numbers now says they can be missing, as they already were in practice.

### Changed

- **Internal: the NWS gridpoint value type now allows `null`.** NWS gridpoint series carry `null` entries, and the server already skipped them. The type now says so. The built JavaScript is unchanged, so no tool output changes.

## [1.52.1] - 2026-11-30

When NASA's satellite fire service was busy or briefly down, `get_wildfire_info` said only that it "returned an error response", the same words it used for answers that will never succeed. It now says when trying again later is likely to work.

### Fixed

- **FIRMS rate limits and server errors now say so.** When no NASA FIRMS product answered `get_wildfire_info`'s satellite path, a rate limit (HTTP 429) and a 500, 502 or 504 server error all read `FIRMS service returned an error response.`, the same text as a forbidden answer or a redirect, so the reader could not tell that trying again later might work. A 429 now reads `FIRMS service rate limit reached. Please try again later.` and every 5xx reads `FIRMS service is temporarily unavailable. Please try again later.`, the text a 503 already had. A 403 and a redirect keep the old text, because trying again does not fix them. A partial answer, where one satellite answers and the other fails, is unchanged.

## [1.52.0] - 2026-11-30

Current conditions said nothing about the snow lying in the mountains, the question behind backcountry trips, ski days and spring runoff in the western US and Alaska. Near an automated SNOTEL site, `get_current_conditions` now ends with that site's snowpack against its own median.

### Added

- **Mountain snowpack on `get_current_conditions`.** Current conditions said nothing about how much snow lies in the mountains, the question behind backcountry trips, ski days and spring runoff. Within 25 km of an automated SNOTEL site of the USDA Natural Resources Conservation Service (NRCS), in the western US and Alaska, the answer now ends with a `Mountain Snowpack (SNOTEL)` section: the site's latest snow water equivalent and its date, the percentage of the site's median for that day, the snow depth, and the site's median seasonal peak. The section names the site, its elevation and its distance and direction from the point, and says that it is measured at the site, not at the requested location. It needs no parameter and is the same on every source (`noaa`, `openmeteo` and `metar`). A site with no snow and no median of snow (a summer day) shows nothing. The server downloads the NRCS active-site list, picks the nearest site itself, and asks NRCS for that site's data by its id alone; no coordinate is sent. If NRCS cannot be reached the section is left out with no message, so its absence does not mean there is no snow. `get_weather_summary` does not show it. Snowpack data: USDA NRCS SNOTEL.

### Changed

- **`check_service_status` lists USDA NRCS SNOTEL among the upstreams it does not check.**

## [1.51.0] - 2026-11-30

The forecast stopped at 16 days, so it could not answer whether the coming months are likely to run warmer, colder, wetter or drier than usual, the question behind planting, heating budgets and long trips. `get_forecast` now returns a monthly seasonal outlook on request, with NOAA's current El Niño / La Niña status.

### Added

- **A seasonal outlook on `get_forecast` (`granularity: "seasonal"`).** The forecast stopped at 16 days, so a question about the coming winter or a trip months away had no answer. `granularity: "seasonal"` now returns one line per month for the next several months (currently seven): how far the month's mean temperature and total precipitation are forecast to sit from the model's own climatology, from ECMWF SEAS5 via Open-Meteo, at any point worldwide, US included. Below the months is the current ENSO status and synopsis from the NOAA Climate Prediction Center, which is left out silently if the CPC page cannot be read, and a short note on how limited seasonal skill is. A point the model does not cover says so and is not a forecast of normal conditions. A failed seasonal request is an error result. `source: "noaa"` and any other forecast option set away from its default are refused before any request. The life-threatening alert banner still appears; the SPC line does not. `get_weather_summary` is unchanged.

### Changed

- **`check_service_status` lists the new upstreams among those it does not check.** The Open-Meteo entry now names the seasonal host, and the NOAA Climate Prediction Center is a new entry.

## [1.50.0] - 2026-11-30

The fire-weather section reported short-term dryness but could not say whether a region was in drought, the slow deficit behind most fire-season and farm questions in the US. It now shows the US Drought Monitor's weekly county category.

### Added

- **The county's drought category in `get_current_conditions` fire weather (`include_fire_weather`).** Fire weather showed the day's indices but said nothing about whether the area was already in drought. A point in a US county now gets one more line in the fire-weather section, from the weekly US Drought Monitor (produced by the National Drought Mitigation Center at the University of Nebraska–Lincoln, USDA and NOAA): the most severe category that covers at least 1% of the county, with its share, the share that is at least abnormally dry, and the change in drought area from four weeks earlier. When drought covers part of the county but no single category reaches 1%, the line gives the total drought share instead. The figures are shares of the county's area on the map date the line names, not a reading at the point. The line is the same on every source (`noaa`, `openmeteo` and `metar`), and a map more than 14 days old is not shown. To find the county, the point's coordinates (4 decimal places) go to the Census.gov geographies lookup; the US Drought Monitor receives only the county code. Outside the US, where Census returns no county, or where the Drought Monitor publishes no figure for it, there is no line. If either lookup fails the line is left out with no message, so its absence does not mean there is no drought. `get_weather_summary` does not show it.

## [1.49.0] - 2026-11-30

Asking `get_weather_imagery` for a finished picture (`composite: true`) worked for radar but returned only tile links for satellite imagery, which most assistants cannot display. Satellite now returns a picture too.

### Added

- **Satellite pictures on `get_weather_imagery` (`composite: true` with `type: "satellite"`).** Asking for a satellite composite used to return only a note beside the tile URLs. It now returns a finished 512×512 map as an image: the latest GOES GeoColor scan around the point, with coastlines, borders and a marker at the location. It covers the Americas and the eastern Pacific. Elsewhere the reply says there is no GOES coverage there and attaches no image. The tile service does not report the scan time, so the reply does not give one. If the coastline layer cannot be fetched, the image comes without outlines, says so, and is not reused. If the satellite imagery itself cannot be fetched, the reply is the usual text and links with a one-line note. A complete satellite composite is reused for 10 minutes. Requests without `composite` are unchanged, and so are radar composites.

## [1.48.0] - 2026-11-30

Asking for a severe-weather briefing or a comparison of places used to mean the assistant had to work out the right sequence of tool calls each time. The server now offers those workflows as prompts, and it tells the assistant the basics when it connects.

### Added

- **Three MCP prompts and a short connection orientation.** Clients that show prompts now offer `severe_weather_briefing`, `trip_weather_check` and `compare_places`. Each is a ready-made request that tells the assistant which tools to call and how to report. The briefing reports official warnings first, and never says "no warnings" unless `get_alerts` returned that for an area it covers. The trip check names the forecast range and will not guess past it. Compare lines up 2 to 5 places like for like, one argument per place, so a name such as "Washington, DC" stays whole. A prompt is hidden when a tool it needs is disabled. The server also sends a short orientation when a client connects. None of this adds to the tool list a client loads.

## [1.47.0] - 2026-11-30

"How much sun will my panels get this week?" had no answer. The forecast showed a UV index, which is a skin-burn scale, not energy. Ask for `include_solar` and it now shows daily solar energy.

### Added

- **Daily solar radiation on `get_forecast` (`include_solar`).** If you run rooftop solar or plan around the sun, ask for `include_solar: true` and the forecast gains a `## Solar` section. Each day shows its irradiation in kWh/m² (the same number as peak sun hours, which you multiply by your system's kW) and its sunshine out of daylight hours. It works on US (NOAA) and international forecasts, daily or hourly. The figure is horizontal irradiation before panel tilt, shading and losses, and the section says so. A day with no data reads "irradiation unavailable", never zero. If the request fails, one line says so and the forecast is still returned. The flag is off by default, so forecasts without it are unchanged.

## [1.46.0] - 2026-11-30

"How many heating degree days did we have last January?" is the standard question behind energy-use and utility-bill comparisons. The archive held every input, but you had to do the sum yourself. Historical output now states it.

### Added

- **Heating and cooling degree days on `get_historical_weather`.** Degree days are the standard figure behind energy-use and utility-bill comparisons. Before this, you had to add up a month of daily means yourself. Open-Meteo historical output now carries one totals line, for example `1340 heating · 0 cooling over 31 days`. Each day's mean is (high + low) / 2, the convention NWS and utilities publish, against 65°F, or 18°C in metric. The totals cover the whole range, are rounded once, and count any day left out for missing data ("over N of M days"). Recent US dates served by NOAA observations show no line.

## [1.45.1] - 2026-11-30

A maintenance release with no change to anything the server does. The live upstream checks run before each release now fail when an upstream answers wrongly, instead of reporting it as a network hiccup.

### Changed

- **Contributors only: every live smoke test now skips only on its service's own transport failure.** Nine files in `tests/live/` used to log any error, assertion failures included, as a network skip, so a green `npm run test:live` did not prove the upstreams answered. They now skip only on each service's exact timeout, connection or rate-limit text (one classifier per service, locked offline in `npm test`) and fail on anything else. This exposed one test that had never been able to pass: the fire-weather check, whose regex could not match an emoji. It is fixed. Nothing a user runs changes.

## [1.45.0] - 2026-11-29

"Is Thursday safe to work outside?" had an answer only for forecasts outside the US. US forecasts come from the National Weather Service, and they showed no heat-stress or frostbite line. Now they do.

### Added

- **Heat-stress and frostbite lines on US forecasts served by NOAA.** Since 1.41.0 a forecast day that reaches heat stress or frostbite risk has carried a line saying so, but only on the Open-Meteo path, so most US forecasts never showed one. NOAA-served forecasts now do. The estimate uses the National Weather Service grid's own hourly temperature, humidity, wind and sky cover, so it cannot disagree with the NOAA high above it. The frostbite line uses the wind chill NWS publishes where it publishes one. On a daily forecast the line sits under the day's first period. On an hourly forecast the lines are gathered by day after the hourly rows. No extra request is made while caching is on, and nothing changes on a mild forecast. The lines stay out of `get_weather_summary`, and their absence is not an all-clear.

## [1.44.1] - 2026-11-29

A maintenance release with no change to anything the server does. A type error in a test file used to pass every check; now it fails the build gate.

### Changed

- **Contributors only: the gate now typechecks every test file.** `npm run typecheck` (`tsc -p tsconfig.eslint.json`) checks `src/` and every test directory, live tests included, and CI runs it after lint. Before this, the build read `src/` only and Vitest strips types without checking them, so a type error in a test was invisible. The 166 type errors this exposed across 39 test files (measured on v1.44.0) are fixed without changing any assertion. Nothing in the published package changed.

## [1.44.0] - 2026-11-29

"Will this be rain or snow?" had no clear answer on the Open-Meteo forecast, which showed one precipitation total per day. A day with snow or a freezing-rain code now says what is falling.

### Added

- **A per-day precipitation-type line on `get_forecast` (Open-Meteo path).** A day with snow or a freezing-drizzle / freezing-rain weather code gets `**Precipitation Type:**` with the snow and rain amounts in your units. Freezing drizzle or freezing rain is marked as possible, read from the day's weather code, not measured. Rain-only and dry days, hourly forecasts and NOAA-served US forecasts are unchanged. The line also appears in `get_weather_summary`'s forecast section on the Open-Meteo path.

## [1.43.0] - 2026-11-29

"Did a tornado or hail hit near here on Tuesday?" had no answer in the server. For a US point and a range of up to seven days, `get_historical_weather` now lists the NOAA Storm Prediction Center's preliminary storm reports near it.

### Added

- **Nearby SPC storm reports on `get_historical_weather` (US).** For a US point, a range of up to seven days, and dates from October 2011 on, the response adds tornado, damaging-wind and hail reports within 25 miles, nearest first, for each SPC report day (12:00 UTC to 12:00 UTC). Each row gives the time (UTC and local), the magnitude in your units, the place, the distance and the report's comment. A quiet day says so under a caveat that the reports are preliminary and not exhaustive. A day that could not be read, has no published file, or has not started yet says that instead, never "no reports". Other points and longer ranges are unchanged.

## [1.42.0] - 2026-11-29

Asking for current conditions from the nearest airport (`source="metar"`) at −30 °F in a strong wind gave no frostbite warning, although the NOAA and model readings for the same place did. The airport reading now carries the same warnings.

### Added

- **Frostbite-risk and heat-stress lines on `get_current_conditions` with `source="metar"`.** In extreme conditions the airport observation now gets the same frostbite-risk or heat-stress (WBGT) line as the other sources. It is computed from the station's own temperature, dew point and sustained wind. The heat line's night and overcast caveats are judged at the station's position and the observation's time, and an obscured sky (a `VV` report) counts as overcast. Nothing changes in moderate weather. (`src/handlers/currentConditionsHandler.ts`)

## [1.41.0] - 2026-11-29

Current conditions already warn about frostbite and heat stress, but a forecast did not, so "will it be safe to work outside on Thursday?" had no answer. On the Open-Meteo forecast path, `get_forecast` now adds a line to each day that is forecast to reach either risk.

### Added

- **Per-day heat-stress and frostbite lines on `get_forecast` (Open-Meteo path).** A day whose worst hour reaches an estimated WBGT of 80 °F or more (with air at 80 °F or more), or a wind chill of −18 °F or less, gets one line naming that hour, the estimate and its band. The line carries the same caveats as the current-conditions lines, including when the hour is at night or under an overcast sky. It appears with no parameter. A mild forecast makes no extra request and looks exactly as before. NOAA-served US forecasts and `get_weather_summary` do not show the lines yet, and their absence is not an all-clear.

## [1.40.5] - 2026-11-29

For anyone reading the server's log: a NOAA request that hit a rate limit and was retried used to write one warning per attempt, up to four for one request. It now writes one, with the attempt count. Nothing a tool returns changes.

### Changed

- **A NOAA request that is retried now writes one log line, with the attempt count, not one per attempt.** A rate limit that recovered on a later attempt is logged once, marked as recovered. A request that is not retried logs exactly as before. Nothing a tool returns changes. (`src/services/noaa.ts`)

## [1.40.4] - 2026-11-29

For anyone reading the server's log: one upstream failure behind the alert banner, the severe-weather outlook line or the forecast discussion used to be written twice, once by the data client and once by the feature. It is now written once. Nothing a tool returns changes.

### Changed

- **An upstream failure behind the critical-alert banner, the SPC outlook line or the forecast discussion now writes one log line, not two.** When the NOAA or SPC client already logged the failure (a rate limit, a rejected request, an SPC request error), its line is kept, because it carries the status, and the element writes nothing more. When the client logged nothing (an outage, a dropped connection, an unreadable file), the element's own warning is the one line. Nothing a tool returns changes. (`src/utils/loggedFailure.ts`, `src/services/noaa.ts`, `src/services/spc.ts`, and the three handlers.)

## [1.40.3] - 2026-11-29

The severe-weather outlook line on `get_forecast` comes from the US Storm Prediction Center, which draws some risk areas a little past the border. A forecast for a Canadian city could therefore show a US outlook. A place whose country is known now gets the line only when that country is the US.

### Fixed

- **A place known to be outside the US no longer gets the SPC outlook line.** The Storm Prediction Center draws some risk areas past the border, so `get_forecast` for a Canadian city could show a US convective outlook. A saved location or `city_name` whose country is known and is not the US now gets no line, and the server does not request the outlook for it. Raw coordinates, and locations saved from coordinates, carry no country and can still show the line near the border.

## [1.40.2] - 2026-11-29

Asking `get_aviation_weather` for nothing at all returned a message that listed every way to name a place except the one this tool is built around, an airport code. The message now leads with `station`.

### Changed

- **`get_aviation_weather` with nothing to look up now says it accepts an airport.** A call with no `station` and no location (each field absent or empty), when the server has no `WEATHER_DEFAULT_LOCATION`, used to return the shared message listing only coordinates, `location_name` and `city_name`. It now lists `station` first, with `station="KJFK"` as an example, and is refused before any request. A configured default location still applies, and other tools keep their message unchanged.

## [1.40.1] - 2026-11-29

Asking for current conditions from the nearest airport (`source="metar"`) by place name or saved location failed with an error every time. The airport-observation service refuses coordinates with more than six decimal places, and every place-name lookup returns seven. This release fixes that.

### Fixed

- **Airport observations work for place names and saved locations again.** `get_current_conditions` with `source="metar"` failed with HTTP 400 for coordinates with more than six decimals, which includes every geocoded and saved location. The station search box is now rounded outward to four decimals before the request.

## [1.40.0] - 2026-11-29

Someone at a harbour or a beach usually wants the tide and what the nearest buoy is reporting, not only the modelled waves. `get_marine_conditions` now adds, automatically, the next 48 hours of high and low tides and the current water level from the nearest NOAA tide station, and the latest reading from the nearest NOAA buoy, whenever one is close enough to be meaningful. Elsewhere one line says no station is near. The observed readings never replace the modelled ones, or the reverse.

### Added

- **`get_marine_conditions` shows observed tides, water levels and buoys near US coasts and the Great Lakes.** After the marine report, a new section lists up to three parts: the predicted high and low tides for the next 48 hours from the nearest NOAA CO-OPS station within 25 km, above MLLW; the current water level from the nearest CO-OPS water-level station within 25 km, with its time and age, above MLLW, or LWD on the Great Lakes; and the latest observation from the nearest NOAA NDBC buoy or coastal station within 50 km, with only the values it published. A water level or buoy observation older than 3 hours is not shown. The data is observed and preliminary, and the section says it is not for navigation. There is no parameter. A part with no station in range is left out; when all three have none, one line says so and that the data is US-centred. A part whose lookup fails says so in one line, and the rest of the reply still renders. The section never fails the tool and is never retried. It is not a fallback between observed and modelled data: it does not replace the modelled sea state, and the model does not fill in a missing observation. There is no station selector, and `get_weather_summary` does not show it. NOAA receives no coordinate: the server reads the national station indexes and the national buoy file and picks the station itself. Both sources are keyless. The `full` preset's `tools/list` answer grows to 34,989 bytes; `basic` and `standard` are unchanged. (`src/handlers/observedWaterSection.ts`, `src/services/coops.ts`, `src/services/ndbc.ts`, `src/utils/tides.ts`, `src/utils/buoyObs.ts`, `src/handlers/marineConditionsHandler.ts`, `src/config/cache.ts`, `docs/TOOLS.md`, `docs/ERROR_HANDLING.md`)

## [1.39.0] - 2026-11-28

A forecast gave the numbers but not the forecasters' reasoning, and said nothing when the Storm Prediction Center had flagged a day for severe thunderstorms. `get_forecast` can now include the local National Weather Service office's own forecast discussion and hazardous weather outlook, verbatim, and it adds one line per day when the point is inside an SPC risk area of Marginal or higher. The SPC line appears only when there is a risk to report; its absence is never an all-clear.

### Added

- **`get_forecast` can include the local National Weather Service forecast discussion.** Pass `include_discussion: true` and the reply ends with the point's NWS office's latest Area Forecast Discussion, the forecasters' own reasoning, and its Hazardous Weather Outlook, both verbatim with their issue times. It works with every forecast mode. Many offices publish no Hazardous Weather Outlook through the NWS API; the reply then says so in one line, which is not a statement that there are no hazards. A product that cannot be fetched is one line saying so, and the forecast still renders. Outside the area US NWS offices serve, one line says that. `get_weather_summary` does not include it.
- **`get_forecast` shows the Storm Prediction Center's convective outlook when a point is at risk.** For each of the next three days inside the requested range, a point inside a Marginal-or-higher severe-thunderstorm risk area gets one line under the forecast, for example `⛈️ **SPC convective outlook:** Slight Risk (level 2 of 5), 7 AM Sun – 6 AM Mon CST`. There is no parameter. The SPC outlook covers the contiguous US; a point just across the border, such as Windsor, Ontario, gets the line when SPC's risk area covers it. The line appears only when there is a risk to report: its absence is never an all-clear, and it is also left out, silently, when the outlook cannot be fetched. The SPC receives no coordinate: the server downloads the national outlook and checks the point itself. `get_weather_summary` does not show it. The `basic` preset's `tools/list` answer grows to 14,102 bytes.

## [1.38.0] - 2026-11-28

Pilots asking about a flight had to piece the picture together elsewhere: this server reported an airport's current METAR, but not what the airport expects over the next day, not the hazards declared over the route, and not what other pilots were reporting. A new tool, `get_aviation_weather`, brings the forecast, the in-force hazard advisories and recent pilot reports for an airport or a point together in one reply. Its hazard section never shows "none" unless it really checked: a feed that failed or could not be read says so.

### Added

- **`get_aviation_weather`: TAFs, SIGMETs, G-AIRMETs and pilot reports for an airport or a point.** Pass an ICAO airport as `station` (for example `KJFK` or `EGLL`), or a location as with any other tool, but not both. The reply lists, in order: the SIGMETs and G-AIRMETs whose area contains the point and that are valid now; the TAF, raw and decoded one line per forecast group (wind, visibility, ceiling, weather), for that airport or, when it has none or a point was asked, the nearest airport with a current TAF, named with its distance and bearing; that airport's raw METAR; and pilot reports within 100 nm from the last 3 hours, newest first. Wind is always in knots, visibility in statute miles, heights in feet with the flight level from 18,000 ft, and times in UTC, whatever the unit settings. Raw TAF, METAR, SIGMET and pilot-report text is shown exactly as published. SIGMETs are worldwide, as received by the NOAA Aviation Weather Center; G-AIRMETs cover the contiguous United States only: a point clearly outside them is told the tool has no AIRMET information for it, and a point near their edge (Juneau, San Juan) is told a "none" holds only if the point is covered. A hazard feed that failed, came back empty or partly empty, is changing forecast cycles, or holds an advisory whose area cannot be read is never shown as "none": the reply says the answer is not an all-clear. A SIGMET that cannot be tested is named with the distance and bearing of its nearest stated point, nearest first. A failed METAR or pilot-report lookup is one line, and the rest of the reply still renders. The tool is in the `full` and `all` presets (alias `aviation`), keyless, and not an official flight briefing. The `full` preset's `tools/list` answer grows to 34,617 bytes; `basic` and `standard` are unchanged, and `get_current_conditions` with `source="metar"` renders exactly as before. (`src/handlers/aviationWeatherHandler.ts`, `src/services/aviationWeather.ts`, `src/utils/aviationHazards.ts`, `src/utils/tafForecast.ts`, `src/utils/pilotReports.ts`, `src/utils/zuluTime.ts`, `src/utils/validation.ts`, `src/config/tools.ts`, `src/config/cache.ts`, `src/server/weatherServer.ts`, `docs/TOOLS.md`, `docs/ERROR_HANDLING.md`)

## [1.37.1] - 2026-11-28

The heat-stress (WBGT) line uses an estimate that assumes full sun. At night or under a fully clouded sky that assumption is false, yet the line carried the same caveat at 22:45 as at noon, so its most alarming bands appeared after dark with nothing to say they likely overstated the stress. The line now says so when the weather source reports night or an overcast sky.

### Changed

- **The heat-stress line says when its full-sun assumption does not hold.** The estimated WBGT assumes full sun, so it most often shows its highest bands after dark, when that assumption is least true. When the source reports night or an overcast sky at observation time, the line's caveat now says so and says the actual heat stress is likely lower than estimated. Night is Open-Meteo's day flag, or on the NOAA path the sun below the horizon at the observation's time. Overcast is a NOAA `OVC` cloud layer, or Open-Meteo cloud cover at 94 % or more. The band, the WBGT figure and the action clause do not change. (`src/handlers/currentConditionsHandler.ts`, `src/utils/thermalStress.ts`, `src/utils/astronomy.ts`)

## [1.37.0] - 2026-11-28

MCP clients showed every tool by its code name, such as `get_weather_summary`, and had no way to tell a weather lookup from a tool that changes your saved locations. Under the MCP defaults, a client had to treat every one of the 17 tools as a possible destructive write. Each tool now says what it is called and what a call does, so a client can label it plainly and ask before only the two calls that change something.

### Added

- **Tools carry display titles and approval hints.** Every tool now declares a display title, such as `Weather Forecast` for `get_forecast`, and MCP annotations that say what a call does. The 15 tools that only fetch data are marked read-only. The two tools that change saved locations, `save_location` and `remove_saved_location`, are marked destructive, so a client can ask before those two and not before a weather lookup. The `tools/list` answer grows by 500 bytes on the default `basic` preset (to 13,861) and by 1,524 bytes on `full` (to 32,970). (`src/config/tools.ts`, `src/server/weatherServer.ts`)

## [1.36.14] - 2026-11-28

When `get_weather_imagery` could not build a composite radar map because a map tile failed to download, the server log carried the HTTP library's own error text, and for a base-map tile the tile's map address too. Every other upstream client already logs a short fixed reason for these failures. The two imagery tile fetches now do the same.

### Fixed

- **Composite-map tile failures log a short fixed reason.** When a composite radar map cannot be built because a map tile fails to download, the server log now records a short fixed reason, such as `GIBS basemap tile too large (OSM_Land_Water_Map)` or `RainViewer radar tile returned status 302`, in place of the HTTP library's own text and the tile's map address. The response does not change: it still falls back to the radar links.

## [1.36.13] - 2026-11-28

Current conditions now say what time zone their observation time is in. Since v1.36.11 the NOAA alert times did, and the METAR path always had. The NOAA and Open-Meteo readings still printed a bare clock, so a reader elsewhere had to guess the zone.

### Changed

- **Current-conditions times name their time zone.** In `get_current_conditions` on the NOAA and Open-Meteo paths, and in the current section of `get_weather_summary`, the `**Time:**` line now ends its clock in the zone abbreviation for that moment, for example `Nov 28, 2026, 12:50 AM CST (25 minutes ago)`. The NOAA note that says a nearer station has not reported since a given time labels that time too. This matches METAR's `**Observed:**` line and the NOAA alert times from v1.36.11. Many non-US zones have no short name in the time-zone data and show a GMT offset instead (`GMT+1` in Berlin in winter). In the hour that repeats when daylight saving ends, the Open-Meteo reading is labelled by the offset it was actually taken in, so the first 1:30 AM reads `CDT` and the second `CST`.

## [1.36.12] - 2026-11-28

A quiet maintenance release. It brings the optional NCEI climate-normals client in line with every other service: an answer that is too large or that redirects now ends in a short fixed error instead of the HTTP library's own wording. No weather output changes. It also tightens one of the project's internal checks, so a commented-out safety setting can no longer pass it.

### Fixed

- **NCEI errors carry fixed text for an oversize or redirected answer.** With `NCEI_API_TOKEN` set, an NCEI answer that is too large, or one that redirects, now carries a short fixed error text (`NCEI response too large`, `NCEI API returned status 301`) in place of the HTTP library's own text. NCEI's error mapper had not been given these two fixed answers. Nothing shows this text today: climate normals still fall back to Open-Meteo, and the output does not change.

## [1.36.11] - 2026-11-28

US weather alerts now say what time zone their times are in. Before this release, a NOAA alert's start and expiry times were bare clock times, such as "Expires: Nov 28, 2026, 3:00 PM". Someone reading from another zone, or an assistant passing the warning on, had to guess the zone. Alerts from the other countries' authorities already carried their offset.

### Changed

- **NOAA alert times name their time zone.** In `get_alerts` for the US and its territories, and in the alerts section of `get_weather_summary`, every alert time now ends in the zone abbreviation for that moment: the `**Effective:**`, `**Expires:**`, `**Onset:**` and `**Ends:**` lines and the header's `**Updated:**` line, for example `Nov 28, 2026, 3:00 PM CST`. Before, these were bare clocks and a reader had to guess the zone. An alert that spans a daylight-saving change shows each end in its own zone name (`CDT`, then `CST`). The Pacific territories show a GMT offset (`GMT+10` for Guam), which is how the time-zone data names those zones. Alert times from the other authorities already carried their offset and do not change.

## [1.36.10] - 2026-11-28

A clean-up release. It removes a place-search code path that nothing has used since v1.35.30, and it closes a small privacy gap found while checking the logs that remain: one error line could copy a coordinate into the default logs. No answer changes.

### Changed

- **Default logs no longer copy the reverse-geocoder's error text.** When OpenStreetMap's Nominatim rejected a request, the server logged its error message as it came. That message can quote the coordinates that were sent, which the default logs must never carry more precisely than two decimal places. It is now logged only with `LOG_PII=true`. What a caller sees is unchanged.

### Removed

- **Internal: an unused place-search code path is gone.** Every place search has gone through the shared geocoder since v1.35.30. This release deletes the older second path, along with its separate 30-day cache and its log lines. No answer changes, and the cache-lifetime check from v1.36.7 no longer needs an exception.

## [1.36.9] - 2026-11-28

On Umnak Island in the eastern Aleutians, including the village of Nikolski, several tools showed times one hour behind the local clock. This release corrects the time zone there. Nothing changes anywhere else.

### Fixed

- **Times at Umnak Island and Nikolski, Alaska, are now shown in Alaska time.** They were shown in Hawaii–Aleutian time, one hour behind, because the time-zone data the server uses places the Adak/Nome boundary too far east. This affected alert effective and expiry times, the life-threatening alert banner, the backup forecast used when the main forecast source is unreachable, airport observations, river and wildfire times, and recent US historical times. The Hawaii–Aleutian islands west of Samalga Pass, Atka and Adak among them, keep Hawaii–Aleutian time.

## [1.36.8] - 2026-11-28

US forecasts showed their times in the location's local time but never said which zone that was, while forecasts for every other country did. This release adds the missing label, so a forecast read from another time zone is no longer ambiguous.

### Changed

- **US forecasts now say which time zone their times are in.** A `get_forecast` answer for a US location, and the forecast section of `get_weather_summary`, now carry a `**Timezone:**` line directly under the elevation, naming the zone that every time below it is shown in (for example `America/Denver`). Forecasts for other countries already had this line; US forecasts showed local times with no label, so a reader in another zone had to guess. The times themselves are unchanged.

## [1.36.7] - 2026-11-27

A maintenance release with no change to any answer. Five of the server's caches had their lifetimes written as bare numbers inside the code that fetches the data, where nobody reviewing the cache settings would see them, among them the wildfire perimeter cache. Every cache lifetime now lives in one place, and a check fails the build if a new one is written as a bare number.

### Changed

- **Every cache lifetime is now a named setting.** Wildfire perimeters (30 minutes), air quality (1 hour), marine conditions (1 hour), the global forecast (2 hours) and US climate normals (kept for the life of the process) now read their lifetimes from the server's one cache configuration. The values themselves are unchanged, so no answer is fresher or staler than before.
- **A build-time check now refuses a cache lifetime written as a bare number,** and checks that each of these five caches uses its own setting rather than another one that happens to hold the same number. One older location-search cache is temporarily exempt until the unused code it belongs to is removed.

## [1.36.6] - 2026-11-27

Twelve of the server's upstream services had no limit on how large an answer could be, and followed redirects without bound. One huge or broken answer could fill the server's memory, and when one arrived it was often retried several times and reported as a library error or a network fault. This release gives every upstream a measured size limit and refuses every redirect, each with a plain, fixed message. Successful answers are unchanged.

### Fixed

- **Every upstream request now refuses a redirect and an oversized answer, and says so plainly.** Each of the twelve services that set no limit before (NOAA, Open-Meteo, Nominatim, the place-name lookup providers, AviationWeather, ACIS, GeoMet, MeteoAlarm, NIFC, Google Pollen, Google Weather and NASA FIRMS) now has a response-size limit of at least eight times the largest answer measured in a sweep on 2026-11-27. An answer over it fails with `<Service> response too large` and is not retried. Before, NOAA, Open-Meteo and METAR downloaded such an answer four times and showed a library error, and the Google and FIRMS services called it a network fault. A redirect is never followed: it fails with a fixed "returned status" message and is not retried, where NOAA used to retry it. Neither failure makes `get_forecast` fall back from Open-Meteo to MET Norway, because neither is transient. On `get_alerts` and `get_wildfire_info` both are errors, never an empty answer. These clients also now fail at 5 s when a direct connection does not open, like the rest; a connected but slow upstream still gets `API_TIMEOUT_MS`. Successful answers are unchanged.

## [1.36.5] - 2026-11-27

When some of the keyless upstreams are down outright, the server gives up on them after 5 seconds instead of waiting for the full request timeout. That limit came from Node's own default connection settings, not from the server: nothing documented it, and a Node upgrade could have changed it without notice. This release sets it in the server and documents it. On Node 22, where it was measured, nothing you can see changes.

### Fixed

- **An unreachable upstream now fails after 5 seconds on these requests because the server sets it, not Node.** This covers the alert feeds for India, the Philippines, Indonesia and Japan, Great Britain's river gauges, the MET Norway forecast fallback, US climate normals, and radar and base-map imagery. A connection that does not open within 5 seconds fails then, with that service's usual timed-out message; once the connection is open, the request gets the full `API_TIMEOUT_MS`. The other upstreams still wait `API_TIMEOUT_MS` for a host that never answers. The value is the one Node has used by default since Node 19, so behaviour is unchanged on Node 22. The `API_TIMEOUT_MS` description in the README now says this.

## [1.36.4] - 2026-11-27

Two places on the US (NOAA) path printed times by the server's own clock instead of the location's: the observation times in recent US weather history, and the dates of the snowfall and ice forecast period. On a server set to a different time zone than the place you asked about, such as a container, a remote host, or any question about somewhere else, those times were hours off and the snowfall period could start on the wrong day. This release prints them in the location's time zone, like every other time the server shows.

### Fixed

- **Recent US weather history and the snowfall and ice forecast period now use the location's time zone, not the server's.** `get_historical_weather` printed each NOAA observation time, and the note that a station stopped reporting, in the server's zone. The winter-weather section of `get_forecast` and `get_weather_summary` could show the period starting a day early or late. On a server whose clock is already in the location's zone, the times and dates are unchanged.

### Changed

- **Recent US weather history now names its time zone.** The NOAA output of `get_historical_weather` has a new `**Timezone:**` line under the data source, so the times above it can be read correctly. The format of each time is unchanged.

## [1.36.3] - 2026-11-27

When the official alert service for India, the Philippines or Indonesia stopped answering, the server kept asking it again before giving up, so a request for alerts there took several times longer than it should have before it reported the problem. It also left those repeat requests running in the background after it had answered. This release gives up after the first request that times out, the way it already does for the US, Canada, Europe and the weather forecasts. Alerts that arrive normally look exactly as before.

### Fixed

- **The national alert feeds for India, the Philippines and Indonesia no longer retry a request that timed out.** When one of those feeds stopped answering, the server tried the same request up to four times before giving up, so `get_alerts` and the alerts section of `get_weather_summary` answered several times later than one timeout. The abandoned retries also kept running in the background after the answer was sent. Measured live on 2026-11-27, while the Philippine feed was not answering: the answer came after about 25 seconds before this change and after about 5 seconds with it. Now a timed-out request fails after the first attempt, and nothing keeps running afterwards. A timed-out alert document is fetched once and counted as unavailable, as before. Rate limits and server errors are still retried. These feeds now match NOAA, Open-Meteo, MeteoAlarm and GeoMet. The error message text is unchanged. (`src/services/nationalCap.ts`)

## [1.36.2] - 2026-11-27

In American Samoa the server showed local times a full day ahead, so an alert that ran out on Tuesday evening read as running until Wednesday evening. Tokelau was a day behind, and two Alaskan villages on the Bering Strait were 21 hours ahead. This release puts those places on their real local time. Nothing changes anywhere else.

### Fixed

- **Local times in American Samoa, Tokelau and parts of western Alaska are no longer a calendar day off.** The server works out a place's time zone from its coordinates when no weather service supplies one. The zone data it used is coarse at the International Date Line, and in three places it named a zone on the wrong side of the line. Tutuila, where almost everyone in American Samoa lives, was given Samoa's zone (UTC+13) instead of its own (UTC−11), so times there were shown a full day ahead: an alert expiring at 6 PM on Tuesday read as 6 PM on Wednesday. Fakaofo in Tokelau was shown a day behind. Gambell on St Lawrence Island and Little Diomede in Alaska were given a Russian zone and shown 21 hours ahead. Those places now get their real local zone; everywhere else is unchanged. The affected times were the effective and expiry times from `get_alerts` when no nearby weather station names a zone, the expiry time in the life-threatening alert banner on `get_forecast`, `get_current_conditions` and `get_weather_summary`, the backup forecast used when Open-Meteo cannot be reached (where the zone also decides which day each hour is counted in), airport observation times from `get_current_conditions` with `source="metar"`, and times in river and wildfire reports. Forecast, current-conditions, marine and air-quality data from Open-Meteo already carried the correct zone and are unchanged.

## [1.36.1] - 2026-11-27

The checks that confirm the European (MeteoAlarm) and Canadian (MSC GeoMet) alert feeds still answer in the shape the server expects could not fail. They treated every error as a network blip, including a feed that changed its format or moved its address. Those are the failures that would make `get_alerts` refuse to answer for Europe or Canada, so the check meant to warn about them before a release was blind to them. This release makes those checks fail when they should. Nothing the server returns changes.

### Testing

- **The live MeteoAlarm and GeoMet feed checks now fail on a real problem.** They pass over a timeout, a refused connection, a rate limit or a server error, which are passing network conditions. They fail on anything else: a feed body in an unexpected shape, a "not found" or "forbidden" answer, an unrecognised error, or a failed check. When a feed has no active warnings, the check says so instead of passing silently.
- **The list of network conditions each check tolerates is itself tested offline.** It is pinned against the exact messages each feed client produces, so a reworded message fails the regular test suite at once instead of surfacing at the next outage.

## [1.36.0] - 2026-11-27

The server read a `.env` file from whatever directory your MCP client started it in, and some clients start it inside the project you have open. A project could therefore change how the server connects, where it sends data, and which keys it uses, without you noticing. This release stops that. **It is a breaking change for anyone who kept settings in a `.env` next to where the server runs:** name the file with `DOTENV_CONFIG_PATH`, or move the settings into your client's `env` block. Weather output is unchanged.

### Changed

- **A `.env` file is read only when you name it.** Set `"DOTENV_CONFIG_PATH": "/path/to/.env"` in your MCP client's `env` block to keep using one. Without it, the server reads no `.env` at all, wherever it is started. Settings in the `env` block itself work exactly as before and still win over the file.

### Security

- **A `.env` in the working directory is no longer read. This is a breaking change.** Both servers loaded `./.env` from wherever the MCP client started them, and a client such as Claude Code starts them inside the open project. So any project you opened could configure the server through its own `.env`: route its traffic through a proxy, turn off TLS certificate checks, send usage events to another analytics endpoint, change the lightning broker, or supply API keys. A `.env` is now read only from the path in `DOTENV_CONFIG_PATH`. **If you relied on `./.env`, add `"DOTENV_CONFIG_PATH": "/path/to/.env"` to your client's `env` block**, or move the settings into that block. Settings in the `env` block still win over the file. Two smaller fixes come with it: `DOTENV_DEBUG` can no longer write dotenv's debug text onto the stdio channel, and a configured file that cannot be read now gives one line on stderr with its error code instead of silence. Thanks to MagicCactus42 for the report and the fix (#131). (`src/config/envFile.ts`)

## [1.35.32] - 2026-11-27

The remote server (`weather-mcp-http`) told its callers more about the machine it runs on than they need: the full path of the saved-locations file, and the raw text of internal errors. One stray error could also stop it for every caller at once. And a wrong `NCEI_API_TOKEN` went unnoticed, because NCEI's refusal was never recognised. This release fixes all three. The local stdio server's output is unchanged, apart from the new token note.

### Security

- **The remote server no longer shows its callers a path on the server or a raw runtime error.** Over `weather-mcp-http`, an unreadable saved-locations file used to report the file's full path, a programming error reported its own text (`Cannot read properties of undefined …`), and the saved-location tools ended every answer with `Storage location: <path>`. A remote caller now reads the same statements with no path, and one fixed sentence in place of an error the runtime or a library wrote. Every message the server writes itself, such as a service outage or a feed that could not be reached, reads as before. The local (stdio) server is unchanged: its caller owns the machine and needs the path. (`src/utils/callerAudience.ts`, `src/errors/ApiError.ts`, `src/services/locationStore.ts`, `src/handlers/savedLocationsHandler.ts`)
- **An error nothing caught no longer prints its message and stack, or stops the remote server for everyone.** Both servers now log such an error as one line with its class and code. An unhandled rejection leaves the server running. An uncaught exception runs the normal bounded shutdown and exits with code 1. Before, Node printed the raw error and exited at once. If you run `weather-mcp-http`, run it under a supervisor that restarts it. (`src/server/processGuards.ts`)
- **The NCEI token is never sent to another host.** The token travels in a request header, and a redirect to another host would have carried it there. The NCEI client now follows no redirects. NCEI serves these requests directly, so nothing changes for a working setup.

### Fixed

- **A rejected `NCEI_API_TOKEN` is now reported.** NCEI refuses a bad token with HTTP 400, which the server did not recognise, so the climate normals quietly came from Open-Meteo with no word about the token. They still do, and the normals section now ends with `*Note: NCEI_API_TOKEN was rejected; these are Open-Meteo normals.*` The server also stops asking NCEI after the first refusal, until it restarts. (`src/services/ncei.ts`, `src/utils/normals.ts`)

### Documentation

- **`docs/REMOTE_HOSTING.md` says where rate limits belong.** The remote server has no rate or connection limit of its own; set them per client address at your reverse proxy.

## [1.35.31] - 2026-11-26

Turning the cache off did not always turn it off. `CACHE_ENABLED=FALSE` (capital letters) left caching on, and even `CACHE_ENABLED=false` was ignored by the river-level, Japanese-warning and MET Norway caches, which kept serving stored answers while `check_service_status` said caching was disabled. `WEATHER_LIGHTNING_PREWARM=FALSE` still opened the lightning connection. A mistyped number such as `CACHE_MAX_SIZE=1000abc` was quietly read as a different number. This release makes these settings mean what they say, and warns when a value is not understood.

### Changed

- **`CACHE_ENABLED` and `WEATHER_LIGHTNING_PREWARM` accept `false` and `0` in any case.** `FALSE`, `False` and `0` now turn caching off and skip the lightning pre-warm. Before, only the exact lowercase `false` worked for the pre-warm, and `false` or `0` for the cache. **A setup that wrote `FALSE` and has been running with caching or the pre-warm on will now have it off**, which is what the setting always asked for. A value that is not `true`, `false`, `1` or `0` now prints one warning on stderr and keeps the default (on). (`src/utils/envBoolean.ts`, `src/config/cache.ts`, `src/server/lightningPrewarm.ts`)
- **`CACHE_MAX_SIZE` and `API_TIMEOUT_MS` must be whole numbers.** A value such as `1000abc`, `1.5` or `1e5` used to be cut down to a different number without a word: `API_TIMEOUT_MS=1e5` became 5 seconds. It now warns and uses the default. Values that were already whole numbers behave exactly as before, including the clamp to the allowed range. (`src/config/cache.ts`)

### Fixed

- **`CACHE_ENABLED=false` turns off every cache.** The Environment Agency river, JMA warning and MET Norway fallback-forecast caches ignored it. With the cache off they now ask the upstream every time, and they send no conditional-request header, because there is no stored answer to revalidate. (`src/services/environmentAgency.ts`, `src/services/jma.ts`, `src/services/metno.ts`)
- **A full cache drops expired entries before live ones.** It used to evict the least recently used entry even while expired entries were still held, so a live forecast could be dropped while a dead alert answer stayed. The `Evictions` count in `check_service_status` now counts only live entries pushed out, so it can read lower for the same traffic. (`src/utils/cache.ts`)

## [1.35.30] - 2026-11-25

`save_location` could save a street address far from where the same text pointed everywhere else. It looked up a query through a different path from `city_name` and `search_location`, one that never asked Census.gov, which is the service that matches a US street address. `350 Fifth Avenue, New York, NY` was saved near Albany, 219 km from the Empire State Building that `city_name` returned for the same text. Every later weather call on that saved name, alerts included, reported the wrong town. `save_location` now uses the same lookup as `city_name`. Place names such as `Seattle, WA` or `Paris, France` already matched and are unchanged.

### Fixed

- **`save_location` resolves a query to the same place as `city_name`.** A `location_query` is now looked up exactly as `city_name` and `search_location` look it up: Census.gov for a US address, then Nominatim, then Open-Meteo. `search_location` with the same text now shows the place a save will store. **An address saved by an earlier version can be at the wrong place.** Save it again with the same `location_query` to fix it. (`src/handlers/savedLocationsHandler.ts`, `src/server/weatherServer.ts`, `tests/unit/save-location-geocode-parity.test.ts`, `docs/TOOLS.md`, `docs/ERROR_HANDLING.md`)

### Changed

- **A street address is saved under its own name.** `save_location` with a `location_query` such as `10 Downing Street, London` now stores `10 Downing Street`, where before it stored the town's name. Saved locations that already exist keep their names until they are saved again.
- **A failed `save_location` lookup reports the same messages as `city_name`.** "No locations found matching …" means no service found the place. "Location lookup is unavailable right now …" means no service answered. A `location_query` of only spaces is refused before any lookup.

## [1.35.29] - 2026-11-25

`get_historical_weather` could keep answering a question about recent weather with the first answer it ever gave. A range that started more than a day ago was cached for as long as the server ran, even when it ended today. Today's part of that answer is not a record yet: the Open-Meteo archive fills it from a forecast model, including hours that have not happened. NOAA observations for the last few days still arrive late. A repeated question now gets fresh data within an hour.

### Fixed

- **A historical range that ends today was cached for good.** `get_historical_weather` chose its cache lifetime from the start of the requested range. A range that ended today, or in the last week, was therefore cached for as long as the server ran, so a repeated question kept returning the first answer. The Open-Meteo archive's answer for today is model data, including hours that have not happened yet. The cache lifetime is now chosen from the end of the range. A range that ends in the last 7 days is refreshed hourly. An older range is still cached for good. Output is unchanged. (`src/config/cache.ts`, `src/services/openmeteo.ts`, `src/services/noaa.ts`, `tests/unit/historical-ttl.test.ts`, `tests/unit/historical-cache-ttl.test.ts`, `tests/unit/config.test.ts`, `.github/CACHING.md`)

## [1.35.28] - 2026-11-25

`get_marine_conditions` could report a calm lake or bay where NOAA publishes no wave forecast at all. Where a forecast office has no wave forecast for a point, it does not leave the data empty. It fills it with zero. The tool read that zero as a real sea state and printed `🟢 Current Conditions: Calm` and "Ideal for all water activities", whatever the water was doing. This happened at every land point inside the Great Lakes and bay regions, such as Traverse City, Duluth, Marquette, Cleveland, Baltimore and Seattle, and on 2026-11-25 at every point in San Francisco Bay. The tool now treats that fill as "not forecast" and answers from the Open-Meteo model instead. NOAA reports that carry a real wave forecast are unchanged.

### Fixed

- **A NOAA grid with no wave forecast no longer reads as a calm sea.** When every value in a NOAA gridpoint's wave-height series is zero, that series is the office's fill for "not forecast". `get_marine_conditions` now leaves the NOAA report out and answers with the Open-Meteo model report, under its usual disclaimer. On land, where the model has no water cell, it answers with the model's no-cell note. A zero inside a series that also has non-zero values is still a reading, and it still bands as `Calm`.
- **No more `0.0s` wave period or `N (0°)` wave direction from a placeholder.** A wave period that displays as `0.0s` is now left out, because a real wave period is never zero. Before, it also added a false "choppy (short period)" to the sea-state line. A wave-direction series of all zeros is left out too. Hampton Roads, for example, publishes a real wave height with no period or direction, and its report now shows the height alone.

### Changed

- **Some points in the NOAA marine regions now show the Open-Meteo report instead of a NOAA report.** This applies to land points inside the Great Lakes and bay regions, to all of San Francisco Bay while NOAA publishes no wave forecast there, and to any NOAA gridpoint with a wave period but no wave height. That last case used to print a NOAA report headed `⚪ Current Conditions: Unknown` with no wave-height line. The Open-Meteo report is a model, so it carries its usual "not suitable for coastal navigation" disclaimer.

## [1.35.27] - 2026-11-25

`get_wildfire_info` could report "no fires" when its data source had actually failed. Both of its sources sometimes answer an error with a normal success status: the US fire-perimeter service sends an error object, and the satellite feed used elsewhere can send a maintenance page or an empty file. The tool read those answers as "nothing found", which on fire data is the one answer that must never be made up. It now recognises an answer it cannot read and reports the failure instead. Normal reports, with or without fires, are unchanged.

### Fixed

- **A wildfire feed's error page no longer reads as "no fires".** `get_wildfire_info` treated any HTTP 200 it could not read as an answer with no fires in it. In the US, the National Interagency Fire Center's map service reports a query error as a 200 with an error object. That rendered "No active wildfires found" and was served from cache for 30 minutes. Outside the US, a NASA FIRMS maintenance page, an empty answer or a file whose rows could not be read rendered "No satellite fire detections". Both now report the failure (`NIFC service returned an unexpected response.`, or `FIRMS returned an unexpected response.` when the first failed satellite's answer was unusable) and cache nothing. When only one satellite's answer is unusable, the report shows the other satellite's detections and names the one left out.

## [1.35.26] - 2026-11-24

`ENABLED_TOOLS` read its tokens once, left to right, so a `+tool` or `-tool` written before a preset acted on an empty set and the preset then undid it. `ENABLED_TOOLS=-alerts,standard` started cleanly, printed no warning, and exposed `get_alerts`, the one tool the operator asked to remove. This release reads the value in two passes: first every preset and tool name, then every modifier. The order between a preset and its modifiers no longer matters. Every documented form (preset first, then modifiers) gives the same tools in the same order as before.

### Fixed

- **A `+tool` or `-tool` written before a preset now applies.** `-alerts,standard` now equals `standard,-alerts`, and `-marine,all` equals `all,-marine`. Before, the removal was silently lost and the tool stayed on. The same applies to additions: `+marine,basic` now gives `basic` plus marine, where the marine tool was dropped. Modifiers still apply in the order written among themselves, so `basic,-alerts,+alerts` keeps alerts on.

### Changed

- **A value of only modifiers now adjusts the default `basic` preset.** Before, it started from an empty set. `+marine` alone goes from one tool to seven (`basic` plus marine), and `-alerts` alone goes from zero tools to five. To expose a single tool, name it bare: `ENABLED_TOOLS=marine`. A value that is blank, only spaces or only commas now gives the default `basic` preset, the same as leaving the variable unset. Before, it gave zero tools. Two things deliberately stay as they were. A misspelt name with no `+` or `-` still adds nothing: `ENABLED_TOOLS=forcast` starts with zero tools and a warning, not with `basic`, because a server that exposes tools you did not name would hide the typo. And removing a tool does not remove its data from `get_weather_summary`: `-alerts` takes `get_alerts` out of the tool list, but the summary still has its alerts section.

## [1.35.25] - 2026-11-24

On the Great Lakes and the major US coastal bays, `get_marine_conditions` reports NOAA's forecast grid. It printed the oldest value in that grid instead of the one for now, so wave height, period and wind were up to half a day stale on every call. Sometimes they were higher than the current forecast and sometimes lower. This release reads the value for the time of the request. Open-Meteo marine reports elsewhere are unchanged.

### Fixed

- **NOAA marine conditions show the current values, not the start of the forecast period.** On the Great Lakes and the US coastal bays, `get_marine_conditions` printed the first value of each NOAA gridpoint series. That is the start of the forecast period, 7 to 13 hours before the request, so every reading was stale. The error ran both ways: on 2026-11-24 Lake Huron printed 2.1 m where the current forecast was 0.9 m, and Lake Superior printed 0.6 m against 0.9 m. Each value now comes from the forecast interval that contains the request time, and is read only under its published unit. A value with no interval at the request time, or under an unexpected unit, is left out rather than guessed. The report's layout is unchanged.

## [1.35.24] - 2026-11-24

Outside the US, `get_wildfire_info` reads NASA FIRMS satellite fire detections. It read only one satellite, Suomi NPP, which stopped publishing on 2 November 2026. Since then the tool said "No satellite fire detections" everywhere outside the US, while two other satellites were still reporting fires. The answer was well formed and carried its not-an-all-clear caveat, so nothing looked wrong. The tool now reads both current satellites and checks on every call that each one is still publishing.

### Fixed

- **Satellite fire detections outside the US are back.** `get_wildfire_info` now reads VIIRS on NOAA-20 and NOAA-21 and merges their detections. A new `**Satellites:**` line names the satellites that contributed. Each cluster's `**Satellite:**` line names every satellite that saw it.
- **A satellite that stops publishing is named, not silently counted as "no fires".** Each satellite's feed is checked for freshness on every call. A stale satellite is left out, and a note gives the date of its last data. A satellite whose request fails is named in a note while the other's detections still show. When every satellite is stale or every request fails, the tool returns an error, not an empty answer. When the freshness check itself cannot be read, the satellite is included as before.

### Changed

- **Without a `FIRMS_MAP_KEY`, the report counts only the last 24 hours, as its heading says.** The keyless regional files hold 25 to 45 hours of detections, and every one was counted as "in the last 24 h". At one point in the Central African Republic that was 393 detections, against 2 on the keyed path for the same 24 hours. Keyless reports now show fewer detections than before. The keyless files also run about two hours behind the keyed service, so a very recent detection can appear only with a key.

## [1.35.23] - 2026-11-23

With the optional Google Weather key set, `get_alerts` uses Google for places outside the keyless alert services. When Google answered with something other than its alerts list, such as a maintenance page or an empty body, the tool said there were no active alerts and repeated that for five minutes. On safety data, a false all-clear is the worst answer the tool can give. It now reports an error instead.

### Fixed

- **A broken Google Weather alerts answer no longer reads as "no alerts".** With `GOOGLE_WEATHER_API_KEY` set, `get_alerts` and the alerts section of `get_weather_summary` printed the green all-clear when Google answered with a maintenance page, a gateway error, an empty body or an answer with no alert list, and served it for five minutes. An alert that was not a record caused an internal error. Both now report `Google Weather API returned an unexpected response.` and cache nothing.

## [1.35.22] - 2026-11-23

A saved-locations file edited by hand could hold an entry that is not a record, such as `"home": null`. One such entry stopped the server from starting when lightning was enabled, broke lookups of other saved locations, and could not be fixed with `save_location`. This release makes every tool name the broken entry and lets `save_location` replace it. Saved locations also gain size limits.

### Fixed

- **The server starts with a broken saved-location entry.** With `get_lightning_activity` enabled, a `null` entry in `locations.json` made the server exit at startup with "Application failed to start". The lightning pre-warm now skips any entry without usable coordinates.
- **A broken entry no longer breaks other lookups.** A `null` entry made a weather tool fail with an internal `TypeError` whenever a saved-location name did not match an alias exactly. Weather tools now refuse a non-record entry by its alias, and they still find the other saved locations by alias or alternate name. A `WEATHER_DEFAULT_LOCATION` that names such an entry is refused. It is never looked up as a place name.
- **`get_saved_location` names a broken entry.** It reported "not found" for an entry that exists and that `list_saved_locations` shows.
- **`save_location` replaces an entry the server cannot read.** Saving with a location over a non-record entry failed, or wrote a record with no `saved_at`. It now writes a complete record and says it replaced an unreadable entry. A save with no location details over such an entry is refused with a message that asks for them.
- **A full re-save over an entry with one bad field works.** If a stored optional field had the wrong type, saving that alias again failed with a message about a parameter you did not send. The bad field is now left out of the new record and named in the response.

### Changed

- **Saved locations have size limits.** `name` and `description` hold 500 characters, `notes` 2,000, `alternateNames` and `activities` 20 entries each, and one file holds 100 locations. A save over a limit is refused and names the field. The 100-location limit applies to a new alias only: you can always update, replace or remove. See [docs/TOOLS.md](./docs/TOOLS.md#14-save_location).
- **An entry that is already over a limit blocks the next save to it.** The entry still lists, shows and works in weather tools. A save to that alias is refused, naming the field and its length, until the same call shortens or clears that field.
- `save_location`'s input schema states the limits (`maxLength`, `maxItems`).

## [1.35.21] - 2026-11-23

`check_service_status` listed USGS as one of the services this server uses but does not check. The server never contacts USGS: US river gauges come from NOAA's NWPS. Such an entry could send you looking for a USGS outage that could not affect your results. This release removes it, along with code and old hand-run test scripts that nothing used. No other tool output changes.

### Fixed

- `check_service_status` no longer lists USGS under "Not checked by this tool". This server never contacts USGS; the unused client behind the entry is removed.

### Removed

- The legacy hand-run scripts under `tests/` (`tests/test_*.ts` and others, and `tests/archived-cdo-tests/`) and the two root analytics scripts, `test-mcp-with-analytics.ts` and `test-mcp-analytics.sh`. No gate ran them and most could no longer start. Use `npm test` for the offline suite and `npm run test:live` for checks against the real upstream APIs.

## [1.35.20] - 2026-11-15

A specially crafted radar or base-map tile could make the finished radar map (`get_weather_imagery` with `composite: true`) use gigabytes of memory, and the cache of finished maps could grow to about 1 GB at the default settings. This release closes both. Maps from the real tile servers look the same as before; a repeated request is still served from the cache.

### Security
- **A finished radar map can no longer be made to use gigabytes of memory.** A PNG tile may carry a second size header, and the image library uses the last one, while the server checked only the first. So a tile that passed the size check could still decode at any size: a 261 KB tile measured 770 MiB, and a smaller second header left a silent transparent hole in the map. Every tile must now carry exactly one header and decode to the expected size, or the map is left out and the links are returned as before. The finished-map cache is also bounded in bytes: it holds 32 maps instead of up to `CACHE_MAX_SIZE` (about 1 GB at the default), and base-map tiles above 32 KiB are used but not cached (the base-map worst case falls from 1 GiB to 32 MiB). This closes a gap in the tile check added in 1.33.12. It is hardening: nothing was exploited, and the image half needs control of the tile bytes from RainViewer or NASA GIBS.

## [1.35.19] - 2026-11-14

Two fire-weather readings for US locations were wrong. The mixing height was about three times too low and the transport wind about one and a half times too high, and both could be hours out of date, so the smoke-dispersion ratings beside them were wrong too. After this update both numbers will look noticeably different: they are now the current values, in feet and mph. The 48-hour severe-weather section of the forecast also now counts the period already in progress.

### Fixed

- **Fire-weather mixing height and transport wind now show the current value, in the right units.** With `include_fire_weather` on a US point, `get_current_conditions` read both from the start of the National Weather Service forecast period, and printed the raw numbers with the wrong unit names: the mixing height is published in metres and was shown as feet, so it read about 3.3 times too low, and the transport wind is published in km/h and was shown as mph, so it read about 1.6 times too high. The dispersion and transport ratings were computed from those wrong numbers. Both now come from the forecast hour that contains the time of the request, are converted to feet and mph, and are rated on the number shown. If the weather service ever publishes either in another unit, that line is left out rather than guessed. The seasonal fire-risk note now uses the month at the location, not on the server.
- **The severe-weather section of `get_forecast` now includes the period already in progress, and its lightning line covers only the next 48 hours.** A thunderstorm or wind-gust chance whose forecast period started before the request was left out, and the lightning level was the highest of the whole forecast, up to eight days ahead, under a heading that says 48 hours.

## [1.35.18] - 2026-11-14

Some dates and times came out one day, or one hour, off depending on the time zone of the computer running the server, not the place you asked about. On a server in the Americas, every daily heading in a historical weather lookup was one day early. And wherever the server was, a "compare with normal" view could measure today's weather against the wrong day's averages. Dates now follow the location's own calendar, whatever zone the server is in.

### Fixed
- **Historical daily headings, the air-quality observation time and the climate-normals day no longer shift with the server's time zone.** `get_historical_weather` printed each daily heading one day early on servers west of UTC, and printed the spring-forward hour twice. `get_air_quality` (and its `get_weather_summary` section) printed the wrong hour during the server's spring-forward hour. With `include_normals`, the Open-Meteo forecast compared against the previous day's normals on servers west of UTC.
- **The climate normals and US records day now follows the location's calendar on every path.** An evening observation in the Americas no longer gets tomorrow's normals on a UTC server, and a morning observation in Asia–Pacific no longer gets yesterday's. The normal high and low you see can therefore differ by a degree from before, when the location's date and the server's date differ.

### Changed
- **`get_historical_weather` now reports an Open-Meteo failure the same way every other tool does**, with the service's own message and help link, instead of a generic "Unable to retrieve historical data" line. Other failures on this path keep the old wording.

## [1.35.17] - 2026-11-14

Asking for radar imagery very close to either pole, or exactly on the 180° meridian, gave a tile address one step past the edge of the map. Near the North Pole, a request for a finished radar map (`composite: true`) failed outright and fell back to links only. Everywhere else, radar and satellite imagery is unchanged.

### Fixed
- **Radar imagery at the poles and at longitude 180 now points at a real map tile.** A point north of about 85°N or south of about 85°S, or on the 180° meridian, used to produce a radar link to a tile outside the map, and `composite: true` near the North Pole failed instead of drawing a map. Those points now get the nearest edge tile.

## [1.35.16] - 2026-11-13

When the server reaches the internet through a proxy (`HTTPS_PROXY`), the proxy is meant only to open a connection to the weather service. Everything after that is protected by the service's own HTTPS certificate. Before this release, if the proxy refused that connection, the server read the proxy's refusal as the weather service's answer, with no certificate behind it. A misbehaving proxy, or anyone able to tamper with the link to it, could hand the server data that looked like a real forecast or alert. This only affects setups that use a proxy.

### Security
- **A proxy's refusal can no longer pass as the weather service's answer.** Previously any reply other than "connected" was handed on as if the weather service had sent it. A reply with a body was read as weather data, and a redirect was followed. Now a 4xx or 5xx refusal reaches the server as its status code only; the proxy's headers and body are discarded. Proxy authentication (407) is reported as before. Any other reply is treated as a dropped connection. Thanks to MagicCactus42 for the report and the fix (#131).

### Changed
- **A proxy that answers oddly now shows as "service temporarily unavailable".** A proxy reply that is neither "connected" nor a 4xx/5xx refusal is now handled as a dropped connection. That kind of failure is retried, so the error takes a few seconds longer to appear. Without a proxy, and through a proxy that works, output is unchanged.

## [1.35.15] - 2026-11-13

The lightning report trusted every message the feed sent. A malformed message could stop the report with an error, a strike dated in the future could show extreme danger from a storm that had not happened, and a strike on the equator or the prime meridian was thrown away, so a storm there could read as a clear sky. Every feed message is now checked before it counts. This release also moves the HTTP entry's web-server libraries past seven moderate advisories.

### Changed
- **`npm test` no longer reaches the internet** (contributors only; nothing a user runs changes). The 14 test files that call real weather services moved to `tests/live/` and run only with `npm run test:live`. `npm test`, CI and the publish workflow run the offline unit and integration tests, and an integration test that tries to reach a non-loopback host now fails with `ENONLOOPBACK`. The lightning tests run against a local MQTT broker, so they pin strike counting, distance and the safety level instead of depending on the weather; one live smoke test still checks the real broker. The release scripts count tests without running them, so a release prep runs the suite once instead of twice.

### Fixed
- **Malformed, oversize and future-dated lightning feed messages are dropped before use.** A strike whose coordinate arrived as text could stop the lightning report with an error, and a strike dated hours ahead of the clock stayed "recent" until the clock caught up, so the report could show extreme danger from a strike that had not happened. Every feed message is now checked for size, shape, coordinate type and range, and time before it is kept. A wrong-typed polarity, amplitude or station count no longer drops the strike; that field reads as absent. Rejected messages are counted in one log warning a minute, which carries no message text. Thanks to MagicCactus42 for the field validation (#132).
- **Lightning strikes on the equator and the prime meridian are no longer dropped.** A strike at latitude 0 or longitude 0 was discarded as incomplete, so a storm there could read as a clear sky.
- **A lightning query at the subscription limit no longer drops the area being queried.** When the server already followed 50 areas, a query for a new one could stop following part of its own area, restart that area's monitoring time, and leave more than 50 areas followed. Two queries at once could also pass the limit together. A query now stops following only as many of the oldest other areas as it needs.
- **The plaintext-connection warning no longer fires for `ssl://`, `tls://`, `wxs://` and `alis://` brokers.** The `mqtt` client treats all four as encrypted: `ssl://` and `tls://` connect over TLS as `mqtts://` does, and `wxs://` and `alis://` are its secure WebSocket schemes for browsers. None of them is a plaintext link, and the connection log line now says `encrypted: true` for them. The scheme is read case-insensitively.

### Security
- **The HTTP entry's web-server libraries are updated past seven moderate advisories.** `hono` moves from 4.13.13 to 4.13.16 and `@hono/node-server` from 2.1.5 to 2.1.6, both reached through the MCP SDK. The advisories cover request-path parsing, middleware scoping and a crash on a reset WebSocket upgrade. The stdio entry does not load either library. If you install from npm, run a fresh install to pick up the fixed versions, because the lockfile does not ship.

## [1.35.14] - 2026-11-11

Three alert answers could tell you less than the truth. A US territory such as Puerto Rico or Guam could be told that alerts were not available there, although NOAA issues them. A long national alert list from India, the Philippines or Indonesia could end in a green check when only part of it had been checked. And an alert that its issuer had cancelled stayed on the list until it expired. Each of these now gives the honest answer.

### Changed
- **With a Google Weather key set, alerts for a US territory now come from NOAA, not Google.** A saved or geocoded location in Puerto Rico, Guam, the Northern Mariana Islands, the US Virgin Islands or American Samoa was sent to the Google Weather API when a key was configured. It now gets NOAA's alerts, with NOAA as the data source, the same as a US state. Other countries outside the built-in coverage still use Google when the key is set.

### Fixed
- **`get_alerts` serves Puerto Rico, Guam, the Northern Mariana Islands, the US Virgin Islands and American Samoa.** A location that carried one of these territories' own country codes was told `Weather alerts are not yet available` when no Google key was set. A `city_name` the geocoder resolved to a territory code, and a saved location that stored one, both reached that answer, and so did `get_weather_summary` for a saved territory location when the country lookup failed. A territory point with no country answer was also told it was not covered. All of these now get NOAA's alerts. NOAA decides which points it serves: at a remote point it rejects, the answer is NOAA's error, never an empty list.
- **A national CAP alert list that was cut short no longer shows a green check.** When the feed for India, the Philippines or Indonesia listed more than 200 alerts, `get_alerts` checked only the first 200 and said so, then printed `✅ No active weather alerts` when none of those covered the point. An alert past the cut could still cover it. The answer now says no alert covering the location was found among those checked, and that this is not an all-clear. A result with matching alerts is unchanged.
- **A cancelled CAP alert is no longer listed.** When a national CAP feed or a MeteoAlarm feed published an `Actual` cancellation of an alert, the cancelled alert stayed in `get_alerts` until its own expiry. It is now removed, even if the cancellation message has itself expired, and also when the cancellation arrives with no alert details of its own. A test or exercise cancellation changes nothing.

## [1.35.13] - 2026-11-11

A US river report could show a green check for a river that was already in flood. The gauge readings behind it were kept for up to a day, and a gauge for which NOAA publishes no flood category was shown with the same green check as a gauge with no flooding. Readings are now at most 30 minutes old, a missing category is shown as missing, and a failed or unusable answer from NOAA's gauge service is reported as an error instead of as an empty search.

### Changed
- **A gauge with no NOAA flood category no longer shows a green check.** NOAA publishes no flood category for many US gauges and reports them as "not defined". The report printed `**Flood Category:** ✅ NOT DEFINED` for them, and `✅ NO FLOODING` when the category was missing altogether. Neither was a finding of no flooding. Such a gauge now reads `**Flood Category:** ⚪ no category published`, on the observed and the forecast line. Where the gauge also has no published flood-stage thresholds, the note under **Flood Stages** says that neither absence is an all-clear, instead of pointing at the category line.
- **An out-of-service US gauge is labelled.** Every gauge showed `**Status:** ✅ Active`. A gauge NOAA reports out of service now shows `**Status:** ❌ Out of Service`. Where it still has a reading, the reading is shown with its observation time.

### Fixed
- **US river gauge status is no longer served up to a day old.** `get_river_conditions` kept each gauge's stage, flow and flood category for 24 hours after the first question about an area, so a river that rose into flood could keep its green check for a day. Gauge status is now at most 30 minutes old, the same as the stage trend beside it. NOAA updates most gauges about once an hour.
- **A failed US gauge-list request is now an error result, and no longer downloads every gauge in the country.** When the request for the gauges around a point failed, including on a rate limit, the server fetched the whole NOAA gauge catalogue instead, which could take longer than the default timeout and then fail after holding the call for its full deadline. The report now shows its error section at once, with `isError: true`.
- **An unusable answer from the US gauge service is an error result, not "No river gauges found".** When NOAA's gauge service answered a request with something other than a gauge list, such as a maintenance page or an error object, `get_river_conditions` read it as an empty list and reported that no gauges were near. It now shows its error section, with `isError: true`, and does not keep the bad answer. A real empty list still gives the no-gauges answer. A single unusable entry in an otherwise good list is left out and the other gauges are shown.

## [1.35.12] - 2026-11-10

A US wildfire report measured each fire from the spot where it was first reported, not from the fire itself. A fire is an area, and that reported spot can be far from it — one live fire's is in the Atlantic, more than 2,000 km from its own burn area. A place 3 km from a burning, partly contained fire could get a report of no fires at all. Distances and danger tiers now use the fire's mapped edge. The same report also stops inventing three values it was never given: a fire count of zero, today's date as a discovery date, and a size of zero acres.

### Fixed
- **A US fire with no published location no longer prints the search radius as its distance.** It is listed with `**Distance:** not reported`, sorted last, and named in the safety assessment, which says not to read the section as an all-clear. It no longer selects a danger tier.
- **US wildfire reports no longer invent a fire count of zero, today's date, or a size of zero.** When fires were returned but none lay within the radius, the report printed `Found 0 active fire`; it now gives the no-fires answer. A fire with no published discovery date printed today's date and `Days Active: 0`, and one with no published size printed `0 acres (0 hectares)`. Both now read `not reported`, and the days-active line is left out.

### Changed
- **US wildfire distances are measured to the fire's mapped perimeter, not to where it started.** `get_wildfire_info` used to measure every NIFC fire to its reported point of origin, which is often kilometres and sometimes far more from the fire itself. A large fire whose edge was close could print a far distance and a low danger tier, or be left out of the report by the radius filter. Distances now go to the nearest edge of the mapped perimeter, and read `0.0 km` when the location is inside it. A new `**Measured to:**` line names the basis under every distance, and the origin line is relabelled `**Point of Origin (reported):**`. A printed distance can move either way: nearer for a large fire, farther where the reported origin was wrong. The danger tier can move with it. Where NIFC publishes no usable perimeter, the reported origin is still used, and the line says so. A reported origin at latitude or longitude 0 is treated as missing, since no fire NIFC covers sits on the equator or the prime meridian. Satellite fire detections outside the US are unchanged.

## [1.35.11] - 2026-11-10

A lightning report could give a plain green all-clear for a stretch of time it never watched. If the connection to the live lightning feed dropped and came back between two questions, the minutes of the outage still counted as watched, though no strike could arrive during them. The report now starts its coverage at the reconnect and says why it is short. A question asked during the outage also no longer opens a second feed connection.

### Fixed
- **A lightning report after a feed outage no longer claims the whole window was watched.** When the connection to the Blitzortung feed dropped and came back between two queries, `get_lightning_activity` and the lightning section of `get_weather_summary` counted the outage as watched time and could print a plain `🟢 SAFE` over minutes in which no strike could be received. Coverage now starts at the reconnect, the report shows `SAFE (LIMITED DATA)`, and it says that the feed connection dropped and was re-established, with the time, instead of calling the area's lookup its first.
- **A lightning query during a feed outage no longer opens a second broker connection.** Each such query used to open a new connection and leave the previous one running. It now waits, for up to 30 seconds, for the server's one connection to come back, and reports the feed as unavailable if it does not.

### Changed
- **Dependencies** — `mqtt` 5.16.0 → 5.16.1 (Dependabot #122), `fast-xml-parser` 5.11.2 → 5.12.0 (#128), and `@modelcontextprotocol/sdk` 1.32.1 → 1.32.2, `axios` 1.20 → 1.21 and `dotenv` 18.0.7 → 18.0.9 (#126); `express` 5.2.1 → 5.3.0 (#124) and `jose` 6.1.3 → 6.2.15 (#129), which only the `weather-mcp-http` entry uses; development-only bumps to ESLint, `typescript-eslint`, `globals`, the Vitest coverage plugin and `@types/node` (#130). Lightning was checked live on `mqtt` 5.16.1. No behaviour change.

## [1.35.10] - 2026-11-10

When the European (MeteoAlarm) or Canadian (MSC GeoMet) alert service answered with something other than its alert list, such as a maintenance page, a gateway error or an empty reply, `get_alerts` and the alerts section of `get_weather_summary` showed the green "no active alerts" message. On safety data that is the worst possible mistake: a reader takes an outage for an all-clear. These answers are now reported as errors. MeteoAlarm's error messages are also now fixed text, and it retries the failures a retry can fix.

### Fixed
- **A broken European or Canadian alerts answer no longer reads as "no alerts".** `get_alerts` and the alerts section of `get_weather_summary` used to print the green all-clear when MeteoAlarm or GeoMet answered with a maintenance page, a gateway error or an empty body. MeteoAlarm also served that all-clear to every caller for five minutes. Both now report an error, `MeteoAlarm feed returned an unexpected shape` or `GeoMet API returned an unexpected shape`, and cache nothing. A malformed warning entry (an `alert`, `identifier` or `info` of the wrong type) fails the whole answer rather than being skipped as empty.
- **MeteoAlarm errors are fixed text.** Failures no longer echo connection details such as `connect EHOSTUNREACH`. Every failed connection reads `Unable to connect to the MeteoAlarm feed service`, and any other transport failure reads `MeteoAlarm request failed`. The full list is in the error-handling guide.

### Changed
- **MeteoAlarm retries a failed connection and no longer retries a timeout.** A failed connection is now retried up to three times, so a European alerts call can take about 7 s longer before it reports one. A timeout is no longer retried, because it has already used the request's time budget, so it reports at once instead of after up to four attempts. This matches how the Canadian GeoMet feed has behaved since 1.34.4.

## [1.35.9] - 2026-11-09

The server's behaviour and output are unchanged; the published code is identical to 1.35.8. This release is for anyone who builds from source or reads the test count. The published count included about a hundred unit tests that could never fail: they checked a copy of the code written inside the test, or arithmetic the test did itself, rather than the server. Several of them claimed to cover safety output, such as the order of NOAA alerts and the "no active alerts" text, that no real test covered at all. Those tests are gone, and each behaviour they claimed now has a real test that fails when the server's code breaks.

### Changed
- **Every unit test now exercises the server's own code.** 100 tests that could not fail are removed. New tests cover what they claimed, through the server's real handlers and services: the order NOAA alerts are listed in and the exact all-clear text; the 48-hour window and the 500-entry cap behind the severe-weather probabilities; the search-radius limits, nearest-first order and radius filter for wildfire and river results; the river-gauge search box; the lightning buffer cap; Markdown escaping of place names in search results and saved locations; and the retry delays for NOAA and Open-Meteo. Each new test was checked by breaking the line it covers and confirming the test failed. The suite count falls from 4,863 to 4,829.
- **Five radar-tile checks stay as they were, on purpose.** Their replacement failed against the real code: at latitudes beyond about ±85°, a radar tile URL points one row past the edge of the tile grid. This release changes no server code, so the old checks stay until that is fixed in a later release.

## [1.35.8] - 2026-11-09

When the climate-normals, fire-weather or severe-weather data could not be fetched, for example because an upstream was rate-limited or down, the response said that data was "not available for this location". That reads as a fact about the place, so a user could conclude a location has no climate record when the request had only failed. A failed fetch now says so and asks you to try again. This release also clears a high-severity advisory in a dependency that every upstream request uses.

### Fixed
- **A failed climate-normals, fire-weather or severe-weather fetch no longer reads as a fact about the place.** `get_forecast` and `get_current_conditions` with `include_normals`, `get_current_conditions` with `include_fire_weather`, and `get_forecast` with `include_severe_weather` all said "not available for this location" when the fetch itself failed, which is a claim about the place, not about the request. A failed fetch now says it "could not be retrieved right now; try again later". The climate-normals section also tells two cases apart. A date with too few samples in the 1991-2020 record reads `No climate normals for <date> at this location — too few samples in the 1991-2020 record.`; that answer is cached and a retry will not change it. A pull that failed reads `Climate normals could not be retrieved right now; try again later.`; nothing is cached, so the next call retries. A station with no fire-weather indices still says `No atmospheric monitoring data available for this location.` All three sections stay optional, the rest of the response is unaffected, and successful output is unchanged.

### Security
- **A high dependency advisory is cleared.** `npm audit` reported `follow-redirects` 1.16.1 (GHSA-mrwp-f3q8-3g9p: cross-realm `sensitiveHeaders` arrays are discarded, so custom credentials can follow a redirect). It is reached through `axios`, which both entries use for every upstream request. The fixed version, 1.16.2, is inside the range `axios` already declares and past npm's seven-day `min-release-age`. (`package-lock.json`)

## [1.35.7] - 2026-10-29

When `get_wildfire_info` or the US river-gauge path of `get_river_conditions` could not reach its data source, it replaced the report with an error message but still marked the response as a success. A client or agent that reads the error flag took the outage for an answer. These failures are now flagged as errors, and the message you read is unchanged. This release also clears two high and four moderate advisories in shipped dependencies. The high pair would have blocked publishing.

### Fixed
- **A wildfire or US river-gauge lookup that fails is now marked as an error in the response.** `get_wildfire_info` (NIFC in the US, NASA FIRMS elsewhere) and `get_river_conditions` (the NWPS gauge list in the US) render a `❌` block in place of the report body when the fetch fails. That response now carries `isError: true`, so a client that checks the error flag no longer reads an outage as a report. The words on screen are unchanged. A rejected `FIRMS_MAP_KEY` with a working keyless fallback, and a single gauge's missing trend or flood stage, are still normal results.

### Security
- **Two high and four moderate dependency advisories are cleared.** `npm audit` reported them in packages the server ships. The two high ones: `body-parser` 2.3.0 (GHSA-27r3-jxmh-p828, denial of service from trailing bytes after a compressed request body) and `zod` 4.3.6 (GHSA-mrhx-c7xc-m3w5, memory exhaustion while validating oversized constrained collections). The four moderate ones are in `fast-uri` 3.1.8, `@hono/node-server` 2.1.0 and `qs` 6.16.0. `body-parser`, `qs` and `@hono/node-server` are reached only by `weather-mcp-http`; the stdio `weather-mcp` loads none of them. `zod` and `fast-uri` sit on the SDK's schema-validation path, which both entries load. The fixed versions are `body-parser` 2.4.0, `zod` 4.6.7, `fast-uri` 3.1.9 (the project's pin is raised to match), `@hono/node-server` 2.1.5 and `qs` 6.16.1. All are inside the ranges already declared, and all are past npm's seven-day `min-release-age`. (`package.json`, `package-lock.json`)

## [1.35.6] - 2026-10-23

The server's behaviour and output are unchanged; the published code is identical to 1.35.5. This release is for anyone who builds from source or runs the test suite. A few unit tests checked how many milliseconds a piece of work took, and on a busy machine they failed even though the code was correct. Those timing checks are gone, so the test suite now passes or fails on correctness alone.

### Changed
- **The unit test suite no longer fails because the machine is busy.** Twelve checks asserted that geohash, distance, radar-URL, alert-sorting and bounds work finished within 5–100 milliseconds. Under load one of them failed in two of three runs (91 ms against a 50 ms limit). Four tests that checked only timing are removed, so the suite has four fewer tests. The other tests keep every correctness check they had. One long geohash comparison test now has an explicit 30-second limit, so a slow run is not reported as a failure. Four checks with limits of 1 second or more stay, unchanged.

## [1.35.5] - 2026-10-22

Behind a proxy that never answers, a tool that makes several requests in a row still took longer than your MCP client waits. Each request stopped at its own timeout, but the timeouts added up: at the default 30 seconds, `get_weather_summary` in the US answered after 180 seconds and `get_alerts` after 90, while the client gave up at 60. A tool call's requests now share one budget, so at the default every tool answers by about 55 seconds, before the client gives up. A retry pause that began just before the budget ran out can add a few seconds; it never reaches 60. Separately, `get_weather_summary` no longer tells you that alerts are not available for a covered country, such as Indonesia, when its country lookup fails. Normal answers are unchanged.

### Fixed
- **A tool that makes several requests now answers within one budget, `max(API_TIMEOUT_MS, 55 s)`, measured from the moment the tool is called.** Behind a proxy that never answers, `get_weather_summary` and `get_alerts` in the US answered at 180 s and 90 s at the default `API_TIMEOUT_MS`. The client gave up at 60 s, so you never saw the server's message. Both now answer at 55 s, as do `get_forecast` with its met.no fallback, `get_marine_conditions` and `get_wildfire_info`. A request gets the smaller of its own timeout and what is left of the budget. A request that starts after the budget is spent fails at once with that service's timed-out message, for example `NOAA API Error: The NOAA weather service is temporarily unavailable. Please try again in a few minutes.` `get_weather_summary` shows each section it could not fetch as `## <section> (unavailable)`, and a spent budget never shows an alerts all-clear. An opt-in `lightning` section can no longer run past the budget: a lightning query started with the budget spent shows its *Live feed unavailable* note at once. The alert feeds of India, the Philippines and Indonesia stop loading alert documents when the budget ends, not 40 s after the feed was reached, and say how many alerts could not be loaded, which is not an all-clear. A list cut short this way is not cached, so the next call loads it in full. A raised `API_TIMEOUT_MS` keeps its one full request: at 120 000, a single-request tool still waits 120 s, and the summary now answers at 120 s instead of one timeout per request. A tool that makes one request, and every answer that arrives in time, is unchanged. This lifts the per-request limit that the v1.35.1 entry disclosed.
- **`get_weather_summary` no longer tells a covered country that weather alerts are not available when the country lookup fails.** For a saved location or a city name, the alerts section looked the country up again from the coordinates. If that lookup failed, a point in a covered country such as Indonesia, India or the Philippines showed *Weather alerts are not yet available for this location*. The section now falls back to the country the location already carries, so it asks the right national feed and reports that feed's own answer or failure. For a point in the United States or Puerto Rico, routing is unchanged, and so is every summary whose lookup succeeds. `get_alerts` called directly already used the saved country and is unchanged.

### Security
- **The `ip-address` dependency is updated to 10.7.4** (GHSA-rxp7-6hxx-x8q5, moderate). Earlier versions could spend quadratic time on a long, crafted IPv6 address, which could stall the process. The server reaches it through the MCP SDK's rate limiter on the `weather-mcp-http` entry and through the lightning feed's proxy support.

## [1.35.4] - 2026-10-21

Behind an HTTPS proxy, two things went wrong. A request that timed out because the proxy never answered left its connection to the proxy open, so a long-running server collected one open connection per hung request. And proxy credentials written percent-encoded in `HTTPS_PROXY` were sent still encoded, so the proxy rejected them. Both are fixed. Without a proxy, nothing changes.

### Changed
- **Proxy credentials in `HTTPS_PROXY` are now percent-decoded before they are sent.** A password containing `@` is written `p%40ss` in the URL. It is now sent as `p@ss`, as curl and Node's own proxy support do. Before, it was sent as `p%40ss` and the proxy refused it. **If your proxy password contains a literal `%`, write it as `%25`.** A malformed escape such as `%ZZ` is sent unchanged rather than failing.

### Fixed
- **A request that times out behind a silent proxy now closes its connection to the proxy.** Before, the request failed on time but left the proxy connection open until the proxy dropped it. A long-running server (`weather-mcp-http`, or a stdio session behind a corporate proxy) gained one open connection per hung request: five timed-out forecasts held ten. The timeout and its message are unchanged.
- **A failed connection to the proxy no longer names the proxy's address.** When the proxy could not be reached, some error text and log lines carried its host and port, for example `connect ECONNREFUSED proxy.example.com:3128`. They now say `proxy connection failed` and keep only the error code. Credentials were never included.

## [1.35.3] - 2026-10-21

Two failure paths said more than they should. A saved-locations file that could not be parsed wrote a fragment of its contents, possibly a saved address, to the log at the default level. A wildfire (NIFC) or radar (RainViewer) failure showed raw network-library text to the user. Both now say only what went wrong, in fixed words. Normal answers are unchanged.

### Security
- **A damaged saved-locations file no longer writes your saved places to the log.** When `~/.weather-mcp/locations.json` was not valid JSON, the log line quoted the part of the file where the parser stopped, which could include a saved location's address. That happened at the default log level. The line now names only the error type and the file path, at every log level. (`src/services/locationStore.ts`)

### Fixed
- **Wildfire and radar failures now show a fixed message instead of raw network text.** A NIFC failure outside its three known cases showed text such as `getaddrinfo ENOTFOUND …`. A RainViewer failure showed the network library's own wording or text from RainViewer's response. Each now says whether the request timed out, could not connect, or got an HTTP error status. Their log lines no longer carry the error's stack. (`src/services/nifc.ts`, `src/services/rainviewer.ts`)

## [1.35.2] - 2026-10-20

When a service failed, the error's "For more information" link could point at a different service. A METAR or geocoding outage sent you to open-meteo.com, and a rate limit always listed the same three NOAA, Open-Meteo and NCEI pages, whichever service had limited you. The link now names the service that failed. The error text and every normal answer are unchanged.

### Fixed
- **An error's "For more information" link now names the service that failed.** Under an AviationWeather (METAR) or Nominatim outage the link pointed to open-meteo.com; it now points to aviationweather.gov or nominatim.org. Under a rate limit every service listed the same three links (the NOAA, Open-Meteo and NCEI documentation pages); it now lists one, the home page of the service that was rate-limited. Outage links for NOAA, Open-Meteo, NCEI and RainViewer are unchanged. This applies where an error shows a "For more information" block; a failed section of `get_weather_summary` and a US river-gauge (NOAA) error show no link, before and after. (`src/errors/ApiError.ts`)

## [1.35.1] - 2026-10-20

Behind a corporate proxy (`HTTPS_PROXY`) that accepted the connection and then never answered, every tool hung with no error until the MCP client gave up, and `API_TIMEOUT_MS` had no effect. Each request to a weather service now stops at its timeout and the tool shows that service's own timed-out message. Normal answers are unchanged.

### Changed
- **`API_TIMEOUT_MS` now bounds the whole request on a wall clock: connect, the proxy and the response body.** Before, it was an inactivity timer, so a response that kept trickling bytes for longer than the limit still succeeded. It now fails at the limit. Raise `API_TIMEOUT_MS` on a very slow link.

### Fixed
- **A request through a proxy that never answers now fails at its timeout instead of hanging.** When `HTTPS_PROXY` named a proxy that accepted the connection and then never answered the `CONNECT`, every upstream request waited with no error until the MCP client gave up, and `API_TIMEOUT_MS` was ignored. Each request now fails at its timeout with that service's existing timed-out message — `AviationWeather API request timed out` for METAR, NOAA's "temporarily unavailable" message for NOAA — and a timeout is still not retried. Clients that set their own timeout keep it: geocoding and the RainViewer radar index (10 seconds), NCEI climate normals (30 seconds), and the `check_service_status` probes (10 seconds). Everything else uses `API_TIMEOUT_MS`. A proxy that resets the `CONNECT` already failed fast with the connection-reset message, and still does. Known limitation: behind a silent proxy, the connection to the proxy itself stays open until the proxy closes it, because the HTTP client's proxy tunnel cannot be cancelled once it has been opened. The limit applies to each request, not to each tool: a tool that makes several requests in a row, such as `get_weather_summary` or `get_alerts` in the US, spends one timeout per request, so at the default 30 seconds it can still take longer than your client waits. Lower `API_TIMEOUT_MS` (5 seconds at the least) if you work behind a proxy that fails this way. (`src/utils/httpDeadline.ts`, every service in `src/services/` that creates an HTTP client)

## [1.35.0] - 2026-10-19

You can now run the server on one machine and reach it from another. The package ships a second command, `weather-mcp-http`, which serves the same tools over Streamable HTTP, so a claude.ai custom connector, Claude Code on a laptop, or an agent on another host can use your own instance. It is for self-hosters, and it requires an OAuth authorization server you already run: every request must carry a valid access token issued for this server. The stdio server you start today is unchanged and does not load any of the new code.

### Added
- **`weather-mcp-http`: a remote entry point over Streamable HTTP, behind OAuth.** A second bin beside `weather-mcp`. It is an OAuth 2.1 resource server: it checks each request's JWT access token against your authorization server's published keys and requires the token's issuer, expiry and audience. The audience must equal the URL clients connect to, so a token issued for another app on the same authorization server is refused. It never issues tokens itself. Only asymmetric signing algorithms are accepted. Clients discover where to log in from the `401` response and the RFC 9728 protected-resource document it points to. The server is stateless (each request stands alone, no session ID), serves an unauthenticated `GET /healthz` for proxy and container probes, refuses requests whose `Host` is not the public URL's host, limits request bodies to 256 KB, and stops on `SIGTERM` or `SIGINT` within 1.5 seconds. Every authenticated caller shares one saved-location store. It needs Node.js 20 or newer. (`src/http.ts`, `src/server/httpApp.ts`, `src/server/tokenVerifier.ts`, `src/server/oauthDiscovery.ts`, `src/config/http.ts`, `package.json`)
- **Five environment variables for the HTTP entry:** `WEATHER_HTTP_HOST` (default `127.0.0.1`), `WEATHER_HTTP_PORT` (default `3939`), `WEATHER_HTTP_PUBLIC_URL` and `WEATHER_OAUTH_ISSUER` (both required), and `WEATHER_OAUTH_REQUIRED_SCOPES` (optional). The stdio server ignores them. (`src/config/http.ts`, `.env.example`)
- **`docs/REMOTE_HOSTING.md`**, covering the authorization-server requirements, the variables, a reverse-proxy recipe, the endpoints and status codes, what is logged, and every startup refusal message. `docs/CLIENT_SETUP.md` gains a *Remote server* section for Claude Code and claude.ai custom connectors.
- **CI runs the HTTP entry's contract tests on every push.** Both files talk only to `127.0.0.1`. (`.github/workflows/ci.yml`, `tests/integration/http-app.test.ts`, `tests/integration/http-entry.test.ts`)

### Changed
- **The documentation now says Node.js 20 or newer, for both servers.** It used to say the stdio server runs on Node.js 18. That has not been true since v1.18.0: on Node 18 both servers stop at startup with `SyntaxError: Unexpected token 'export'` from the `astronomy-engine` dependency. Nothing in the code changed, and the `engines` field in `package.json` still says `>=18.0.0` until the supported-Node decision is made on its own. If you run Node 18 today, the server already does not start for you; upgrade to 20 or newer.

### Security
- **Advisories in the `express` / `hono` subtree are now reachable for HTTP deployments.** Until this release the server only ever constructed the SDK's stdio transport, so advisories in the SDK's HTTP dependencies were unreachable. That still holds for `weather-mcp`, which loads none of that code. It does not hold for `weather-mcp-http`, which runs `express`, the SDK's Streamable HTTP transport and `jose` on every request: an advisory there is triaged as reachable for anyone running the HTTP entry. `express` and `jose` are now declared dependencies rather than transitive ones, at the versions the SDK already used. (`SECURITY.md`, `package.json`)
- **The HTTP entry refuses to start without OAuth configuration.** There is no anonymous mode. It exits before binding any port when the public URL or issuer is missing or not `https` (loopback excepted), when the public URL is not written in canonical form (it is compared to the token audience character for character, so write `https://host/`, not `https://host`), or when the issuer's metadata cannot be read within 10 seconds or names a different issuer. No log line carries the `Authorization` header, a token, a token claim or the subject, at any log level and with `LOG_PII=true`. (`src/http.ts`, `SECURITY.md`)

## [1.34.9] - 2026-10-17

When NOAA or Open-Meteo could not be reached because a connection dropped, DNS failed for a moment, or the network was unreachable, the tools showed the HTTP client's own error text, such as `Request failed: read ECONNRESET`. That looks like a bug in the server, not an outage upstream, and in one case it printed a network address. These failures now show the same plain "temporarily unavailable" message an unreachable host already got. Successful answers are unchanged, and so is how often a request is retried.

### Changed
- **Open-Meteo is spelled with its hyphen in error messages.** Every Open-Meteo error read `OpenMeteo API Error: …`, and the outage text read `The OpenMeteo weather service …`, which used the code's identifier rather than the service's name. They now read `Open-Meteo API Error: …` and `The Open-Meteo weather service …`, and a rate limit reads `Rate limit exceeded for Open-Meteo`. Only the spelling changes. The identifier itself is unchanged, so logs and analytics still say `OpenMeteo`. (`src/errors/ApiError.ts`, `tests/unit/errors.test.ts`)

### Fixed
- **A dropped connection to NOAA or Open-Meteo now reads as an outage, not as a raw client error.** When NOAA or Open-Meteo could not be reached, only an unresolvable host or a refused connection got the "temporarily unavailable" message. A dropped connection, a temporary DNS failure or an unreachable network showed the HTTP client's own error text instead, for example `NOAA API Error: Request failed: read ECONNRESET`, which looks like a fault in the server rather than an outage upstream. Every failure to connect now shows `The NOAA weather service is temporarily unavailable. Please try again in a few minutes.` (or the Open-Meteo equivalent), with the service's own help link. In `get_weather_summary`, a failed section likewise reads `NOAA API is currently unavailable` or `Open-Meteo API is currently unavailable` instead of the raw text. Retry behaviour does not change, and `get_forecast` outside the US still answers from MET Norway when Open-Meteo cannot be reached. The connection-failure examples in `docs/ERROR_HANDLING.md` now show the message that is actually rendered. (`src/services/noaa.ts`, `src/services/openmeteo.ts`, `tests/unit/noaa-openmeteo-connect-codes.test.ts`, `docs/ERROR_HANDLING.md`)

## [1.34.8] - 2026-10-16

This release changes nothing you will see when you use the server: every tool answers exactly as it did in 1.34.7. It is for people who work on the code. A promise that nobody waits for can fail with no one noticing, and in one case (fixed in 1.34.5) such a failure could have stopped the server. The linter now catches that pattern on every change and in CI, so it is found before it can ship.

### Changed

- **The lint gate now catches a promise nobody waits for.** `npm run lint` also runs typescript-eslint's `no-floating-promises` and `no-misused-promises` over `src/` and `tests/`: the first flags a promise that is never awaited or handled, the second a promise handed to a callback that discards it — the `setInterval(async …)` shape that needed the v1.34.5 fix. The rules read types through a lint-only `tsconfig.eslint.json` with the TypeScript 6 API, while the build stays on TypeScript 7 and never reads that file. `src/` had no findings. Five integration-test mocks that spied through an untyped cast were given typed spies, with no test behaviour changed. Lint takes about 18 seconds instead of about 9.5. No server behaviour or output changes. (`eslint.config.js`, `tsconfig.eslint.json`, `tests/integration/almanac.test.ts`, `tests/integration/global-wildfire.test.ts`, `tests/integration/imagery-composite.test.ts`, `CLAUDE.md`)

## [1.34.7] - 2026-10-16

When a national alert feed could not be reached at all, `get_alerts` told you an "unknown error" had occurred, which looks like a fault in the server rather than an outage at the publisher. The feeds for India, the Philippines, Indonesia and Japan now report a failed connection as exactly that, the way Canada's alerts already did. Nothing else about alerts changed: the messages, the answers and the retry behaviour are the same as before.

### Fixed
- **An alert feed that cannot be reached now says so, instead of reporting an unknown error.** On 2026-10-15 the Philippine feed (PAGASA) could not be reached from this network at all, and `get_alerts` for a Philippine point failed with "Unknown error occurred while contacting the PAGASA-DOST alert feed", which reads like a fault in the server rather than an outage at the publisher. The national alert feeds for India, the Philippines and Indonesia, and Japan's JMA feed, now report "Unable to connect to the … alert feed" for every kind of failed connection: a host or network that cannot be reached, a dropped connection, or a temporary DNS failure. Before, only an unresolvable host or a refused connection got that message. `get_weather_summary` shows the same message in its `## alerts (unavailable)` section. A failed connection is still not retried, exactly as an unresolvable host already was, so a feed that is down fails after one attempt rather than backing off. Every message string is unchanged; only which failures reach the connect message changed. Canada's alerts already worked this way and are unchanged. (`src/utils/connectionFailure.ts`, `src/services/nationalCap.ts`, `src/services/jma.ts`, `src/services/geomet.ts`, `tests/unit/connection-failure.test.ts`, `tests/unit/national-cap-service.test.ts`, `tests/unit/jma-service.test.ts`)

## [1.34.6] - 2026-10-15

When the aviation weather service stopped answering, a METAR request for current conditions could keep trying for about two minutes before it failed, long after your AI client had already given up on it. The server was retrying a request that had already used its whole timeout. It now fails once, at the timeout, and still retries the short failures that are worth another try. Successful answers and error messages are unchanged.

### Fixed
- **METAR observations no longer retry a request that has already timed out.** `get_current_conditions` with `source="metar"` reads NOAA's Aviation Weather Center. A request that timed out was retried up to three more times, each one using the whole configured timeout, so against an upstream that never answered the tool spent up to about two minutes before failing, while your client gives up after one minute. A timeout is now not retried: the request fails at the configured timeout (30 s by default). A gateway error (502, 503 or 504) or a failed connection is still retried up to three times with backoff, waiting at most about 7 s in total. Against a local server that accepts and never answers, with a 2 s timeout, the request now makes one attempt and fails in 2 s, where it made four and failed in about 13 s. The error message is unchanged, and so is every successful answer: the same 4 renders (Seattle and London, both unit systems) were byte-identical before and after. (`src/services/aviationWeather.ts`, `tests/unit/metar-service.test.ts`, `docs/ERROR_HANDLING.md`)

## [1.34.5] - 2026-10-15

A lightning answer could report its coverage as starting later than it really did. The lightning service tidies up its subscriptions in the background, and a query that arrived for an area at the moment that area was being dropped lost the start of its coverage window. The same housekeeping could, in principle, stop the whole server if it ever failed, because nothing caught the failure. This release fixes both. Lightning answers are otherwise unchanged.

### Fixed
- **A lightning query that arrives while an idle area is being unsubscribed now keeps that area.** The lightning service runs a housekeeping pass every 15 minutes that unsubscribes areas nobody has asked about for an hour, and it evicts the oldest area when a query needs room past the 50-subscription cap. Both marked the area as gone only after the broker confirmed the unsubscribe. A `get_lightning_activity` query (or the lightning section of `get_weather_summary`) that arrived in that gap treated the area as still subscribed, collected for its 10 seconds while the broker dropped it, and then reported its coverage window with that area's start missing. This was reproduced against the live broker. Both paths now mark the area as gone before they unsubscribe, so the query re-subscribes it and its coverage starts from its own request. The housekeeping pass could also, in principle, end the whole server if it ever failed: the failure was an unhandled promise rejection, and Node's default for that is to exit. No such failure has been observed. A failed pass now logs one warning and the next pass tries again. The two "failed to unsubscribe" warnings, and the new one, log the error's name and code rather than the MQTT client's error text, which can name the broker host — as the subscribe path already does. Lightning results are otherwise unchanged. (`src/services/blitzortung.ts`, `tests/unit/blitzortung-prune.test.ts`)

### Changed
- **Dependencies** — `@modelcontextprotocol/sdk` 1.30.1 → 1.32.1, `dotenv` 18.0.4 → 18.0.6 and `fast-xml-parser` 5.11.1 → 5.11.2 (Dependabot #114, #113); `proxy-addr` 2.0.7 → 2.0.8, reached only through the SDK's HTTP layer, which this stdio server never starts (#117); a development-only `source-map-js` bump (#116). No behaviour change. (`package.json`, `package-lock.json`)

## [1.34.4] - 2026-10-04

When something in front of Environment and Climate Change Canada's alert service answered with a brief error — a busy gateway, a rate limit, a dropped connection — a Canadian weather-alert request failed at once and showed you that gateway's own text, even though the server was meant to wait a moment and try again. Alerts are safety information, so a hiccup of a second or two should not cost you the answer. This release makes those retries happen, keeps a request that times out from being repeated, and makes every error you see from this service plain text written by this server. Answers are unchanged whenever the service responds normally.

### Fixed
- **Canadian weather alerts are now retried when GeoMet answers through a gateway error.** `get_alerts` for a Canadian point, and the alerts section of `get_weather_summary` there, read Environment and Climate Change Canada's MSC GeoMet. Its retry loop was meant to retry a rate limit or a server error up to three times, but it decided by looking for words such as "server error" in the error message, and that message was taken from the response body when the body had a `message` field. GeoMet's own error bodies never carry one, but a gateway or firewall in front of it answering a 503 or a 429 with JSON does — so during an outage, the one time the retry matters, the request failed at once with the gateway's text. The loop now decides by the HTTP status: a 429, a 5xx or a failed connection is retried up to three times with backoff, waiting at most about 7 s in total. A failed connection — refused, unresolvable, reset or unreachable, including a momentary DNS failure — was not retried before and now is. A timeout is not retried: it has already used the whole configured timeout, so a Canadian alert request against a GeoMet that never answers now fails at that timeout (30 s by default) instead of after four of them (about 2 minutes). Every GeoMet error message is now fixed text written by this server; text from the response body or from the HTTP client is never shown. Answers are unchanged whenever GeoMet responds normally: the same 8 renders (Toronto and Vancouver, both tools, both unit systems) were byte-identical before and after. (`src/services/geomet.ts`, `tests/unit/geomet.test.ts`, `docs/ERROR_HANDLING.md`)

## [1.34.3] - 2026-10-03

This release changes nothing you will see when you use the server: every tool answers exactly as it did in 1.34.2, checked byte for byte. It is for people who work on the code. The project's own rules — no stray console output, which would corrupt the connection to your AI client; no untyped values in the server code; no circular imports — were written down but enforced only by review. A linter now checks them on every change and in CI, so a slip is caught before it can ship.

### Changed
- **ESLint now runs in the pre-commit gate and in CI.** `npm run lint` checks `src/`, `tests/` and `scripts/` with typescript-eslint's recommended rules, bans `console` in `src/` outside the logger and the config parsers that run before it exists (stdout is the MCP transport), and fails on any import cycle. The build stays on TypeScript 7. typescript-eslint cannot parse with TypeScript 7, which has no JS API yet, so `package.json` installs the TypeScript 6 API alongside it as `typescript` (the TypeScript team's `@typescript/typescript6` package), with the compiler as `@typescript/native`; the pair collapses back to one entry once typescript-eslint supports TypeScript 7. The existing findings were cleared with no behaviour change: twenty unused catch bindings, fourteen explicit `any` types in `src/` replaced with real ones (two geocoding callbacks keep theirs, with the reason stated beside them), unused test and script variables, and twelve stale `eslint-disable` comments written before the repo had a linter. Rendered output for a US and a non-US point in both unit systems is byte-identical to v1.34.2. (`eslint.config.js`, `package.json`, `.github/workflows/ci.yml`, `CLAUDE.md`, `CONTRIBUTING.md`)

## [1.34.2] - 2026-10-02

When Open-Meteo or the US National Weather Service answered with a brief rate limit or a server error, the request failed at once, even though the server was built to wait a moment and try again. That retry never ran, so a hiccup of a second or two reached you as an error. This release makes those retries happen. A request that times out is still not repeated, so a slow service fails at your configured timeout rather than several times later. Answers are unchanged whenever the services respond normally.

### Fixed
- **Open-Meteo and NOAA now retry a rate limit, a server error or a failed connection.** Each upstream call was meant to retry these up to three times with backoff, but since the first release it never did. The retry loops looked for words such as "rate limit" in the error message, and the typed errors the services actually throw never contain them, so every 429, 5xx and connection failure failed at once. The loops now decide by error class. A 429, a 5xx or a refused connection is retried up to three times, with at most about 7 s of waiting in total. A timeout is not retried: it has already used the whole configured timeout, so a timed-out request fails at that timeout, and `get_forecast`'s MET Norway fallback outside the US answers at that point instead of after four timeouts. The climate-normals pull keeps its own single retry. The life-threatening alert banner, the fire-weather, severe-weather and winter-weather sections and the timezone-only station lookups are extras that never fail a response, so they still make one attempt and do not wait out an outage. No rendered output changes: the same 20 renders were byte-identical before and after. (`src/services/openmeteo.ts`, `src/services/noaa.ts`, `src/errors/ApiError.ts`, `tests/unit/retry-by-class.test.ts`)

## [1.34.1] - 2026-10-02

A lightning check for a place near the 180° line of longitude, such as Fiji, Tonga or the far east of Russia, watched only one side of that line. Strikes a few kilometres across it were never received, and the report still said the area was fully monitored, so "no lightning nearby" could be wrong in exactly the places where the search circle crosses the line. This release watches both sides. Lightning checks everywhere else are unchanged.

### Fixed
- **Lightning queries near the antimeridian now watch both sides of it.** A lightning query whose radius reached ±180° longitude (around Fiji, Chukotka or the eastern waters of Tonga) previously monitored only one side of the line, yet still reported complete coverage. The subscription area was cut off at the line, and the coverage check walked the same cut-off set, so strikes a few kilometres across the line were never received and the report did not say so. Subscriptions now cross the line: the search box is kept on the unwrapped longitude line, containment is tested modulo 360°, and a box that crosses also starts from the far side's edge cell. Such a query may now hold up to twice the usual number of subscriptions (at most 18, measured over a 19,040-row sweep of the globe). A saved location near the line uses the same larger share of the 50-subscription budget that saved locations are watched with at startup, so several of them can now reach that limit sooner; a location that does not fit is skipped with a warning, as before, and none is dropped to make room. The precision chosen is the same as before on every row, and the 17,280 rows whose search box does not cross the line subscribe exactly the same cells as before, so their strike counts and verdicts are unchanged. This is not a regression: subscriptions have stopped at the line since the tile search shipped. (`src/utils/geohash.ts`, `tests/unit/geohash-antimeridian.test.ts`)

## [1.34.0] - 2026-10-01

Asking whether it will rain during a 30-minute walk used to get an hourly answer: one chance of rain for the whole hour, which cannot say whether the shower comes at a quarter past or at a quarter to. This release adds a two-hour forecast in 15-minute steps for the places where a weather model actually computes rain at that resolution, the contiguous US and nearby Canada and Mexico, and Central Europe. Everywhere else it says plainly that it has no 15-minute data, instead of showing numbers that only look precise. Daily and hourly forecasts are unchanged.

### Added
- **A 15-minute precipitation nowcast on `get_forecast`.** `granularity: "minutely"` shows the next two hours in 15-minute steps, which answers "will it rain in the next half hour?" — something an hourly forecast cannot. It uses the two models that publish native 15-minute precipitation: HRRR (the contiguous US and nearby Canada and Mexico, updated hourly) and ICON-D2 (Central Europe, updated every 3 hours), each asked by name through Open-Meteo. The model's own answer decides whether a point is covered. Elsewhere you get a plain disclosure that no 15-minute model covers the location and that this is not a forecast of dry weather. Each quarter shows a band (none, trace, light, moderate or heavy), never an amount, because consecutive model runs can disagree about individual showers. The chance of precipitation is shown once per hour and labelled as hourly, because the upstream 15-minute probability is the hourly figure interpolated. A failed fetch is an error: there is no MET Norway fallback, since MET Norway has no 15-minute product. `source: "noaa"`, `compare_models` and `ensemble_spread` cannot be combined with it. Daily and hourly forecasts are unchanged, checked byte for byte. (`src/utils/nowcast.ts`, `src/services/openmeteo.ts`, `src/handlers/forecastHandler.ts`, `src/server/weatherServer.ts`, `src/utils/validation.ts`, `src/config/cache.ts`, `src/types/openmeteo.ts`, `docs/TOOLS.md`, `docs/ERROR_HANDLING.md`)

## [1.33.23] - 2026-10-01

Installing the server pulled in a small geohash package whose latest release ships about 280 KB of unrelated AI-agent transcripts, and it declared its other small single-maintainer dependencies with version ranges. The lockfile that pins exact versions is not published, so those ranges are what your install resolves: a new release of any of them could reach you without anyone here having seen it. This release removes that package and pins the other two exactly. Weather tools and their output are unchanged.

### Changed
- **One fewer package is installed with the server, and the other two small dependencies are pinned exactly.** `ngeohash` is no longer a runtime dependency: the three functions the server calls (`encode`, `decode`, `neighbor`) are now vendored in `src/vendor/ngeohash.ts`, with the upstream MIT notice and provenance in its header, and a test compares them with the upstream package across a coordinate sweep that includes the antimeridian, the poles and uppercase or invalid characters. The reason is the package itself: `ngeohash` 0.6.4 ships about 280 KB of unrelated AI-agent review transcripts inside its published tarball, roughly 85% of its size, and that landed in every install of this server. `tz-lookup` and `astronomy-engine` stay dependencies but are now pinned to exact versions (`6.1.25`, `2.1.19`) instead of caret ranges, because `package-lock.json` is not published: a range is what your install resolves, so it could pick up a release nobody here has seen. Lightning subscriptions, local times and astronomy output are unchanged, checked byte for byte against the previous release. A future security fix in either pinned package now needs a deliberate bump rather than arriving on its own. Closes [#73](https://github.com/weather-mcp/weather-mcp/issues/73) part (b); part (a) shipped in 1.25.0. (`src/vendor/ngeohash.ts`, `src/utils/geohash.ts`, `tests/unit/vendor-ngeohash.test.ts`, `package.json`, `package-lock.json`, `SECURITY.md`, `CLAUDE.md`)

## [1.33.22] - 2026-10-01

With analytics switched on at the most detailed level, an empty salt file in your home directory made the server drop every analytics event, on every start, without saying so. An interrupted first start could leave that file empty. Analytics is off by default and no analytics endpoint is live, so this reached only someone who had opted in. Weather tools and their output are unchanged.

### Fixed
- **An empty analytics salt file no longer drops every analytics event.** With analytics enabled at the `detailed` level, an empty or whitespace-only `~/.weather-mcp/analytics-salt` was used as the salt, and every event was dropped. The server now replaces an empty file with a new salt. A salt file that holds a value is still never overwritten. The file is now written to a temporary file and renamed into place, so an interrupted first start can no longer leave it empty.

### Changed
- **A salt file the server cannot read is now left untouched.** Before, the server could try to overwrite it with a new salt. Now it keeps a new salt in memory for that run and changes nothing on disk, so a passing read error can never replace a salt that was fine.

## [1.33.21] - 2026-09-30

Nothing changes in the package itself. A release now stops on a high or critical advisory in a shipped dependency, on a `src/` module or directory missing from the `CLAUDE.md` architecture map, and on an absolute home path committed to the repo. The September `qs` advisories were moderate and would still pass this gate.

### Added
- **The publish workflow audits the shipped dependency tree.** A new step runs `npm audit --omit=dev --audit-level=high` after the tests and before publishing. A high or critical advisory in a dependency that ships stops the release. There is no bypass.
- **`check-doc-versions.sh` fails on two more things.** It fails when a top-level `src/` file or a `src/` directory has no row in the `CLAUDE.md` architecture map, or when a module in an enumerated directory is not named in the map; `types/` and `analytics/` are described by pattern and are excluded. Only the map itself counts, so a file mentioned elsewhere in `CLAUDE.md` is still reported as missing. It also fails when any tracked file holds an absolute home path, other than the placeholders `/home/you/` and `/home/user/`.

### Changed
- **`prepublishOnly` now audits the shipped tree after building,** so a workstation `npm publish` is gated too. `npm run audit` keeps its broader pre-commit check over all dependencies at `moderate`.

## [1.33.20] - 2026-09-30

Every start of the server wrote a small secret file into your home directory, even with analytics switched off. Analytics is off by default, so almost every install carried a file for a feature it never used. Only the most detailed analytics level ever reads that file. The server now creates it only then. Weather tools and their output are unchanged.

### Fixed
- **The server no longer creates `~/.weather-mcp/analytics-salt` on every start.** The salt only makes the detailed analytics level's session hash one-way, and nothing else reads it. It is now created only when analytics is enabled at the `detailed` level. A default install, and one at `minimal` or `standard`, writes nothing to your home directory for analytics. A salt file left by an earlier version is unused unless you turn on `detailed`, and you can delete it.

## [1.33.19] - 2026-09-30

The security policy promised more privacy than the server delivers. It said no personal data was collected or stored, that the server sent no telemetry, that every call used HTTPS, and that nothing sensitive left your machine. None of that was true in every setup. `SECURITY.md` now says, service by service, what leaves your machine and what stays on it. No behaviour changed; only the documents did.

### Changed
- **`SECURITY.md` says what each service receives.** Your coordinates go to the weather service that answers the request. A place name you type goes, as typed, to Census.gov, Nominatim and the Open-Meteo geocoder. The NCEI token travels in a request header, the FIRMS key in the URL path and the Google keys in the URL query. The default lightning feed connection is unencrypted, and with pre-warming on it tells the broker roughly where your saved places are. The page also names the two files the server keeps in `~/.weather-mcp`. One is the analytics salt, which is created even when analytics is off.
- **The analytics docs list the fields that are actually sent.** `.env.example` and the local analytics guide describe each analytics level as the server really fills it, and say which reserved fields are never filled. They also note that the endpoint sees your connection's IP address. The salt comment no longer calls it per-session, and a dead documentation link is fixed.
- **The README says four optional keys, not three,** and "no telemetry unless you opt in".
- **Dependencies** — `dotenv` 17 → 18, `mqtt` 5.15 → 5.16 and `@modelcontextprotocol/sdk` 1.30.0 → 1.30.1 (Dependabot #108, #105, #107); development-only bumps to the `vitest` pair, `tsx` and `@types/node` (#109). The `dotenv` 18 major drops preloading and `.env.vault`, and this server uses neither; it still loads a `.env` from the working directory, and it still writes nothing to stdout, which carries the MCP protocol. Lightning still connects on `mqtt` 5.16. No behaviour change.

## [1.33.18] - 2026-09-30

When a place name could not be looked up, the error blamed Open-Meteo for every failure. It also reported a lookup service that was down as if the place did not exist, and asked you to check the spelling. During an outage you could spend time correcting a name that was never wrong. The error now says which service failed and how, and it tells an outage apart from a place that does not exist. Successful lookups return exactly what they did before.

### Fixed

- **A failed location lookup now names the service that actually failed.** When a place name could not be looked up, the error blamed Open-Meteo even when Census.gov or OpenStreetMap was the service that failed. A server error or an unreachable service was listed as "No results found". The error now names each service with what happened to it: found no match, timed out, rate-limited, or unavailable. When every lookup service is down, the message says the lookup is unavailable and suggests retrying or passing coordinates. It no longer says that no place matched and asks you to check the spelling. A `WEATHER_DEFAULT_LOCATION` place name that cannot be looked up during an outage is no longer called "not a geocodable place name". With debug logging on, a failed lookup no longer writes the upstream error text to the log unless `LOG_PII` is set. (`src/services/geocoding.ts`, `src/utils/locationResolver.ts`)

## [1.33.17] - 2026-09-30

Version 1.33.14 spaced OpenStreetMap geocoding requests one second apart, but it assumed the server was never busy for longer than that. If the server stalled for more than a second while several lookups were waiting, those lookups could leave together as soon as it resumed. That can break the geocoder's usage policy. The spacing now holds through a stall. Nothing changes in what the tools return.

### Fixed

- **Geocoding keeps its one-second spacing even when the server is briefly stalled.** If the server was busy for more than a second while several OpenStreetMap lookups were waiting, the waiting lookups could all be sent at the same moment once it resumed. Each waiting lookup now checks when the previous one actually started before it goes out, so they still leave at least one second apart. The spacing also no longer stretches when the system clock is corrected. Tool replies do not change. (`src/utils/requestSpacer.ts`)

## [1.33.16] - 2026-09-29

This release only matters if you turned on the optional usage analytics. With analytics on, an analytics server that was slow or unreachable could hold the server open at shutdown until the shutdown time limit ran out, and then the server exited with an error code, even though nothing was wrong with the weather tools. A server that dropped the connection partway through its reply could leave an upload waiting forever. Uploads now have a fixed time limit, and shutdown always leaves room for the rest of its work. Tool replies do not change, and analytics stays off unless you configure it.

### Fixed

- **The analytics upload can no longer delay or fail shutdown.** It has an absolute deadline, discards the response body, and settles when the server drops the connection. At shutdown it flushes under its own shorter deadline, so a slow or unreachable analytics endpoint no longer turns a clean shutdown into exit 1. No analytics log line carries the endpoint's hostname. Analytics stays off unless `ANALYTICS_ENDPOINT` is set.

## [1.33.15] - 2026-09-29

This release changes nothing the server does. The unit tests could reach the real weather services, so a run could pass or fail depending on the network, and a test that was meant to be offline could be online without anyone noticing. The unit tests now refuse every outbound connection, and CI runs them that way. Tool replies, settings and logs are the same as in 1.33.14.

### Changed

- **The unit test suite now refuses network connections.** It passes on a machine with no internet. The security suite's acceptance tests now check the request each service builds, not only that the call did not throw. No user-visible behaviour changed.

## [1.33.14] - 2026-09-29

OpenStreetMap's geocoder allows one request per second. When several lookups ran at once, the server could send two or three in the same second. That breaks the geocoder's usage policy and risks a block, which would make alert routing fall back to a coarser method. Lookups now wait their turn, and identical lookups that arrive together go out once. Nothing changes in what the tools return.

### Fixed

- **Geocoding no longer breaks OpenStreetMap's one-request-per-second rule.** Several lookups at once — a place-name search alongside an alert check, or three tools asked about one point together — could send two or three requests to Nominatim in the same second. That breaks its usage policy and invites a block, which would push alert routing onto its coarser coordinate fallback. Requests from both of the server's Nominatim clients are now spaced one second apart, and identical lookups that arrive together are sent once. The pace holds within one server process; several server processes on one machine each keep their own. Tool replies do not change. (`src/utils/requestSpacer.ts`, `src/services/nominatim.ts`, `src/services/geocoding.ts`, `src/server/weatherServer.ts`)

## [1.33.13] - 2026-09-29

The server's log named the places you asked about. With no settings changed, it wrote your geocoding searches, saved-location aliases and addresses, precise coordinates, and the text of failed requests to stderr, where MCP clients keep it in their own log files. Default logs now carry none of that. You can switch the detail back on with `LOG_PII=true` while debugging. This release also clears the moderate `ip-address` advisory that earlier releases carried.

### Changed

- **Default log lines are shorter, and some fields have new names.** If you read or parse the server's stderr, a failed tool call now logs `argKeys` (the argument names) and the error class in place of `args` and the error message. Several coordinate fields are now named `lat`/`lon` and rounded to two decimals. Set `LOG_PII=true` to get queries, aliases, error text and full-precision coordinates back. Tool replies do not change. (`src/server/weatherServer.ts`, `src/utils/logger.ts`)

### Security

- **Default logs no longer name your locations.** With nothing configured, the server's stderr log carried the text of geocoding queries, the alias and full address of every saved location it wrote, precise coordinates when NOAA or Open-Meteo declined a point and in climate-normals lookups, and — when a tool call failed — the arguments and error text, which name the place the user asked about. Default logs now carry the tool name, the error class and the argument names, round coordinates to about 1 km, and omit place text at every `LOG_LEVEL`. Set `LOG_PII=true` to log queries, aliases, error text and full-precision coordinates while debugging; the saved address is never logged. Several log lines now name coordinates `lat`/`lon`, as the other rounded lines already did. (`src/utils/logger.ts`, `src/server/weatherServer.ts`, `src/services/nominatim.ts`, `src/services/geocoding.ts`, `src/services/locationStore.ts`, `src/utils/normals.ts`, `src/utils/locationResolver.ts`, the forecast, current-conditions, historical, alerts and summary handlers, `README.md`, `SECURITY.md`)
- **The moderate `ip-address` advisories are cleared.** `npm audit` reported `ip-address` 10.5.0 as **moderate**: GHSA-rpw4-54j3-4h4q (`isLinkLocal()` matches `fe80::/64` instead of `fe80::/10`) and GHSA-2vr4-cq9g-pvrc (the NAT64 local-use range is not classified). The package is reached through `@modelcontextprotocol/sdk` → `express-rate-limit` and through `mqtt` → `socks`. It is now 10.7.2, which was published on 2026-09-15 and is past npm's seven-day `min-release-age`. No other dependency changes. (`package-lock.json`)

## [1.33.12] - 2026-09-29

Radar imagery trusted two things it does not control: the tile paths in RainViewer's frame list, and the bytes of every map tile it downloads. A tampered frame list could have pointed the tile links, and the tiles fetched for a composite map, at another server, and an oversized or malformed tile was decoded in full before anything checked it. Both are now checked before they are used. In normal use nothing changes: the same radar links and the same composite maps come back. If RainViewer ever sends a frame list in an unexpected shape, the tool now reports an error rather than showing it.

### Security

- **Radar imagery no longer trusts the tile paths and tile bytes it receives.** The radar frame list from RainViewer names a path for each frame, and the server joined that path straight onto the tile host. A path starting with `@` would have moved every tile URL to another host, both in the text the tool returns and in the tiles it fetches for `composite: true`. A frame time that was not a number stopped the tool with a raw `RangeError`. Tile downloads also had no size limit and followed redirects, and each tile was fully decoded before its dimensions were checked. Every frame path and time is now checked when the list arrives, and one bad frame refuses the whole list. A radar tile is fetched only from exactly `https://tilecache.rainviewer.com`. Every metadata and tile request follows no redirects and caps the response size, and every tile's PNG header is checked for the expected size, with no interlacing, before it is decoded or cached. A refused tile drops only the composite image, as any other composite failure does. This is hardening: nothing was exploited, and it needed control of RainViewer's response. (`src/services/rainviewer.ts`, `src/handlers/weatherImageryHandler.ts`, `src/services/basemap.ts`, `src/utils/composite.ts`)

## [1.33.11] - 2026-09-28

Your saved locations were stored where other people could read them. On a new install, the server created `~/.weather-mcp` and `locations.json` so that every account on the same machine could read the file and see the places you had saved, such as home and work. A new install now creates both so that only your account can read them. An install from an earlier version is not changed. To make it private, run `chmod 700 ~/.weather-mcp && chmod 600 ~/.weather-mcp/locations.json`. This release also clears two high-severity advisories in a dependency that the server uses to check tool inputs.

### Security

- **New saved-location files can be read only by your account.** Under the usual umask `022`, the directory was created `0755` and the file `0644`. The directory is now created `0700` and the file `0600`, and the temporary file each save writes is `0600` from the moment it is created. A file or directory that already exists keeps its permissions. A save never tightens them, because the file may be a symlink that another tool manages. To make an earlier install private, run the `chmod` line above once. This applies on Linux and macOS. Windows does not use these permission bits. (`src/services/locationStore.ts`)
- **A save that cannot read the existing file's permissions now fails instead of replacing the file.** If the server could not read the permissions of an existing `locations.json` for any reason other than the file being missing, it treated the file as missing and wrote a new one over it. With new files now created `0600`, that write would have silently changed the old file's permissions. The save now fails with the usual `Failed to save locations to …` message, and the file keeps its content and permissions. A missing file is still an ordinary first save. (`src/services/locationStore.ts`)
- **Two high-severity advisories in `fast-uri` are cleared.** `npm audit` reported `fast-uri` 3.1.6 as **high**: GHSA-qw65-cvwx-89v3 (authority injection through an unvalidated port) and GHSA-58mr-gqgx-xq4g (host confusion through an unclosed bracket in the authority). The package is reached through `@modelcontextprotocol/sdk` → `ajv` → `fast-uri`. Version 3.1.6 was the exact version that the `overrides` entry pinned in v1.25.x to clear an earlier advisory, and the new advisories cover it. The pin now names 3.1.8, which was published on 2026-09-15 and is past npm's seven-day `min-release-age`. The one moderate advisory in `ip-address` is unchanged and still open. (`package.json`, `package-lock.json`)

## [1.33.10] - 2026-09-28

Two names were not treated as names. A saved location called `__proto__` or `constructor` could not be saved, looked up or removed correctly: one was silently dropped, and the other appeared to exist on an empty list. The same two words in `ENABLED_TOOLS` stopped the server from starting. Both are now ordinary names everywhere: a saved alias round-trips like any other, and an unknown tool name gets the usual warning.

### Fixed

- **Saved-location aliases named `__proto__` and `constructor` now work like any other alias.** `save_location` with the alias `__proto__` reported success and saved nothing. `constructor` behaved as if it already existed: it was reported as "Updated" and saved without a `saved_at`. On an empty list, `get_saved_location`, `remove_saved_location` and any weather tool's `location_name` answered for these two names as if a broken entry existed, and `remove_saved_location` reported a removal. Every lowercase alias is now an ordinary name. (`src/services/locationStore.ts`)
- **`ENABLED_TOOLS=constructor` no longer stops the server from starting.** It failed at startup with `TypeError: function is not iterable`, and `__proto__` failed the same way. `basic,+constructor` enabled a nonsense entry and gave no warning. These names now get the existing unknown-tool warning, like any other unknown name. (`src/config/tools.ts`)

## [1.33.9] - 2026-09-28

`save_location` checked the type of a new `name` only when you gave coordinates directly. On an update or a geocoded save, a `name` such as `42` was written to your saved-locations file before anything noticed, and from then on `list_saved_locations` and `get_saved_location` failed for every location, not just that one. A value is now checked before anything is written. An entry that a hand edit has already broken is named, with the field at fault, and every other location keeps working. A saved location with a broken coordinate is refused with its name, never sent to a weather service and never swapped for a place name.

### Changed

- **The `save_location` description says that `name` cannot be cleared.** It said an empty value clears a field. That holds for `description`, `alternateNames`, `notes` and `activities`; an empty `name` is treated as not supplied and keeps the current one. (`src/server/weatherServer.ts`)
- **A non-string `name` with direct coordinates now reads `name must be a string`.** It used to read "name parameter is required when providing coordinates directly", which was wrong for a name that was given but not text. An omitted or empty `name` still gets the "required" message.

### Fixed

- **`save_location` no longer writes a non-string `name` before it fails.** On a partial update or a geocoded save, a `name` such as `42` was written to `~/.weather-mcp/locations.json`, and only the confirmation then failed — after which every `list_saved_locations` and `get_saved_location` failed on it too. A non-string `name` is now refused before anything is written, on every branch, with `name must be a string`, and the store refuses any wrong-typed record whatever writes it. (`src/handlers/savedLocationsHandler.ts`, `src/services/locationStore.ts`, `src/utils/savedLocationShape.ts`)
- **A malformed hand-edited entry is named instead of breaking every listing.** `list_saved_locations` names the alias and the field at fault and renders every other entry; `get_saved_location` refuses it with the field and the file's path; the file is never modified. A saved alias whose coordinates are not numbers is refused by every weather tool with its alias named, instead of being sent upstream — and a `WEATHER_DEFAULT_LOCATION` set to it is refused rather than geocoded as a place name. A malformed neighbour's `alternateNames` no longer breaks other lookups, and a country code that is not text is ignored in favour of the coordinate lookup. (`src/handlers/savedLocationsHandler.ts`, `src/utils/locationResolver.ts`, `docs/ERROR_HANDLING.md`)

## [1.33.8] - 2026-09-28

When a weather service answered the `check_service_status` probe with HTTP 200 and no body, the report labelled it an error status, and the verdict said the service "answered with HTTP 200". A success code was called an error, and only the message line said what happened. The report now names it an empty answer, and the label, the message and the verdict agree. The NOAA probe did not check the body at all, so an empty NOAA answer read as a normal one. It now gets the same check as Open-Meteo.

### Changed

- **`check_service_status` has a fifth per-service label.** A 200 with no body now renders `❌ Empty answer (HTTP 200)`, and the verdict names it as "answered HTTP 200 with an empty body". Its Recommended Actions block is the upstream's status page and contacts, the same block an error answer gets. Anything that matched `❌ Error status (HTTP 200)` needs updating. The four existing labels, every existing verdict, the not-checked line, and the version and cache sections are byte-identical. (`src/utils/serviceStatusProbe.ts`, `src/handlers/statusHandler.ts`, `docs/ERROR_HANDLING.md`, `docs/TOOLS.md`)

### Fixed

- **An empty 200 no longer renders as an error status.** The probe outcome type had no member for an answer with a good status and no body, so the Open-Meteo probe filed it under the error outcome, and every render site then printed "error status" beside a 200. The outcome type gains `empty_body`, classified once in `src/utils/serviceStatusProbe.ts`, and each of the three render sites has its own arm for it.
- **The NOAA probe now treats an empty 200 the way the Open-Meteo probe has since v1.33.1.** It read the status alone, so a 200 with no body rendered `✅ Answered normally` and counted the service as reachable. Both probes now classify through the same function. Proof: the adapter-seam unit tests drive both probes through their real interceptor with an empty-string, `null` and `undefined` body (`tests/unit/service-status-probes.test.ts`); the handler tests pin the new label, section and verdicts whole (`tests/unit/status-handler.test.ts`). (`src/services/noaa.ts`, `src/services/openmeteo.ts`)

## [1.33.7] - 2026-09-27

`get_alerts` shows Japan Meteorological Agency warnings, but no captured example showed one, so a reader could not see how they look. The Tokyo trip example now includes a live JMA capture. Each captured example also named a server version beside its capture date. That version was read when the example was captured, so it never matched the release the example shipped in. The stamp now names the date only. Tool output does not change.

### Documentation

- **The Tokyo trip example now shows Japanese weather warnings.** A third exchange asks about warnings before an evening harbor cruise. It answers from a live `get_alerts` capture: a 雷注意報 (Advisory for Thunderstorm) for the Tokyo Region, with the Japanese name as published, an English gloss, the warning's status and JMA code, and JMA's required attribution. The trip's forecast and radar answers are rewritten against the new captures. The forecast answer had named August dates over a capture of late-September days. (`examples/weekend-trip-planning.md`, `examples/README.md`)
- **Captured examples are stamped with their capture date only.** Each example now ends `*Captured <date> — …*`, with no server version. The dates on the other examples are kept, because each still records when that file was captured. (`examples/`, `scripts/capture-examples.mjs`)
- **The example harness warns when a capture comes back without what it exists to show.** If JMA has nothing in force for Tokyo when the examples are regenerated, the harness prints a warning, and the capture still succeeds. A quiet day is a true answer, so it is flagged for the person regenerating the examples, not treated as a failure. (`scripts/capture-examples.mjs`)

## [1.33.6] - 2026-09-27

An MCP client ends a session by closing the server's input and waiting for it to exit. This server did not notice. It kept running until the client gave up and sent `SIGTERM`, which the MCP SDK's own client does after a 2-second wait. With lightning pre-warm on it stayed connected to the lightning broker the whole time. This release makes the server shut down as soon as its client closes the session. The shutdown is bounded and happens once, and it disconnects from the broker on the way out. Weather output does not change.

### Fixed

- **The server now exits when its client closes stdin.** MCP clients end a stdio session by closing the server's input. The server ignored that and stayed running until the client fell back to `SIGTERM`. It now shuts down on stdin EOF, when the transport closes, or on `SIGTERM`/`SIGINT`. It does this once however many of these arrive, and it takes at most 1.5 seconds. On the way out it also disconnects from the lightning broker. Background housekeeping timers no longer keep the process alive. (`src/server/shutdown.ts`, `src/index.ts`, `src/utils/cache.ts`, `src/services/blitzortung.ts`)
- **A shutdown that goes wrong now exits with code 1 and says why.** If a shutdown step fails, the remaining steps still run, the failure is logged by step name and error code, and the exit code is 1. This includes a broker disconnect that reports an error, which used to be logged as a clean disconnect. A step that stalls is cut off at the 1.5-second limit, with a warning that names it. The error text itself is not logged, because a broker error can carry the broker's address. (`src/server/shutdown.ts`, `src/services/blitzortung.ts`)

### Changed

- **The shutdown log lines have new wording.** On shutdown, stderr used to show `Received SIGTERM, shutting down gracefully...`, `Analytics flushed`, `Cache cleared` and `Server closed`. It now shows `Shutting down` with the reason (`stdin end`, `stdin close`, `transport closed`, `SIGTERM` or `SIGINT`), then `Shutdown complete`. Update anything that watches the log for the old lines. (`src/index.ts`, `src/server/shutdown.ts`)

## [1.33.5] - 2026-09-27

You can point the lightning tool at your own broker with `BLITZORTUNG_MQTT_URL`, and that address can carry a username and password. The server wrote the whole address, credentials included, to its log each time it connected, so anyone who could read the log could read the password. This release keeps the credentials out of the log. The log still names the broker by scheme, host and port. Nothing changes if you use the default broker, and the lightning report reads exactly as before.

### Security

- **The lightning broker's credentials no longer reach the log.** A `BLITZORTUNG_MQTT_URL` carrying a username, password or query token (`mqtts://user:pass@host:8883`, or a token in the query string) was written verbatim to stderr on every connect and reconnect, and a connection error copied the transport's own message into the log. The connect lines now show only the scheme, host and port, and a connection error logs its name and code. The broker still receives the credentials. Nothing `get_lightning_activity` renders changes. (`src/utils/logger.ts`, `src/services/blitzortung.ts`, `docs/ERROR_HANDLING.md`, `.env.example`)

## [1.33.4] - 2026-09-26

Analytics is off unless you turn it on. If you did turn it on without naming a server, it still tried to send usage events to a built-in address on a domain this project does not own. That address did not even resolve. If anyone ever registered it, opted-in servers would have started sending to them with no further consent. This release removes the built-in address. Analytics now sends only to a server you name yourself. If you name none, it tells you so at startup and stays off. The default setup, with analytics off, is unchanged.

### Changed

- **Analytics no longer has a default endpoint.** `ANALYTICS_ENABLED=true` with no `ANALYTICS_ENDPOINT` used to post usage events to `https://analytics.weather-mcp.com/v1/events`, a host on a domain this project does not use, and which does not resolve. Now the server logs one warning — `ANALYTICS_ENABLED=true but ANALYTICS_ENDPOINT is not set; analytics stays off (there is no default endpoint)` — and sends nothing. Events go only to an endpoint you name, after the same HTTPS and domain-name checks as before; an endpoint that fails them still logs `Invalid ANALYTICS_ENDPOINT configuration: …` and disables analytics. With `ANALYTICS_ENABLED` unset nothing changes: analytics is off by default and stays off, and startup logs the same lines as before. (`src/analytics/config.ts`, `src/analytics/types.ts`, `src/analytics/collector.ts`, `.env.example`, `docs/analytics/LOCAL_ANALYTICS_GUIDE.md`, `docs/analytics/MCP_ANALYTICS_SECURITY_GUIDE.md`)

## [1.33.3] - 2026-09-26

Airport (METAR) reports could turn a missing measurement into a false zero. If a station sent its temperature or wind speed as an explicit `null`, the report showed 32°F or "0 mph", which looks like a real reading. This release leaves those lines out instead. Reports that carry their measurements look exactly as before.

### Fixed

- **`get_current_conditions` with `source: "metar"` no longer turns a null measurement into zero.** If a station report carries temperature, dew point, wind speed or gust as JSON `null` rather than leaving the field out, that line is now omitted, as it already was for a missing field. Before, a null temperature rendered as 32°F, and a null wind speed rendered as "0 mph", even when `include_fire_weather` said on the same page that the report omits wind speed. No live report sent a null in a 400-station sample, so this guards a case that can happen, not one seen in the wild. Output for reports that carry these values is byte-identical. (`src/handlers/currentConditionsHandler.ts`, `src/types/aviationWeather.ts`)

## [1.33.2] - 2026-09-26

`check_service_status` ends with a list of the services it does not check, so you know which failures it cannot diagnose. Nothing kept that list complete: a provider could drop off it, or a new one could be added without joining it, and every test still passed. This release adds that check to the test suite. The tool's output is unchanged.

### Changed

- **The "Not checked by this tool" line in `check_service_status` can no longer silently lose a provider.** The test suite used to check only that every file in `src/services/` was accounted for. One file often talks to several upstreams, so removing a provider from the line, or adding a new upstream to an existing file, passed unnoticed. The suite now also checks every upstream host named in `src/services/`: each one must be either probed by the tool or named on that line, and a host listed as a documentation link must not be one the code sends requests to. Nothing rendered changes. Proof: the host-inventory tests in `tests/unit/status-handler.test.ts`, which go red on the deletion that previously passed (GOTCHAS G105). (`src/utils/serviceStatusCoverage.ts`)

## [1.33.1] - 2026-09-26

`check_service_status` could not tell a problem on your own machine from an outage at the weather services. A rate limit, a server error, a timeout and a dead local proxy all rendered as the same "may be experiencing issues". When the failure was local, it said "Both weather APIs are experiencing issues" and listed NOAA's operations phone number. The tool now reports what each check actually saw: a normal answer, a rate limit, an error status (named), or no answer at all. When neither service answered, it tells you to check your own network first.

### Changed

- **`check_service_status` output text changed.** The per-service `**Status:**` label is now one of four states: `✅ Answered normally`, `⚠️ Rate limited (HTTP 429)`, `❌ Error status (HTTP nnn)` and `❌ No response`. The partial headline is `⚠️ One Service Answered Normally`, and its second line names what the other service did. When neither service answered normally, the verdict is `❌ Neither Service Answered` (no HTTP response from either) or `❌ Neither Service Answered Normally` (any other mix). The Recommended Actions block now depends on the outcome. Anything that matched on `✅ Operational`, `❌ Issues Detected`, `Partial Service Availability` or `Both weather APIs are experiencing issues` needs updating. The both-up verdict, the not-checked line, and the version and cache sections are unchanged. (`src/handlers/statusHandler.ts`, `examples/README.md`, `docs/TOOLS.md`, `docs/ERROR_HANDLING.md`)

### Fixed

- **`check_service_status` no longer blames the weather APIs for a failure on this machine.** Each probe classified failures in a `catch` that ran after the client's response interceptor had already rewritten every axios error. So a rate limit, a 404, a server error and a refused connection all rendered as "may be experiencing issues". A dead local proxy that failed in milliseconds was reported as "Both weather APIs are experiencing issues", with NOAA's operations contact below it. Each probe now accepts every HTTP status and reads it itself, and the four outcomes render differently. The upstream's contact lines appear only when it answered with an error. When neither service returned an HTTP response, the verdict points at this machine's network first. Proof: the adapter-seam unit tests drive both probes through their real interceptor (`tests/unit/service-status-probes.test.ts`); the handler tests pin every label, action block and verdict (`tests/unit/status-handler.test.ts`); the live dead-proxy and forced 429/503 runs are recorded against the previous release in the QA record. (`src/services/noaa.ts`, `src/services/openmeteo.ts`, `src/utils/serviceStatusProbe.ts`, `tests/integration/error-recovery.test.ts`)

## [1.33.0] - 2026-09-25

Airport observations had no fire-weather reading. `source: "metar"` is the only way to get a measured observation outside the US, and asking it for `include_fire_weather` returned only a note that the index was not available on that source. The METAR source now computes the same Fosberg Fire Weather Index as the Open-Meteo path, from the station's own measurements. No other output changes.

### Added

- **Fire weather on the METAR source.** `get_current_conditions` with `source: "metar"` and `include_fire_weather: true` now shows a Fosberg Fire Weather Index. It is computed from the station's own temperature, dew point and sustained wind, and it uses the humidity the report prints. Temperature and wind are the station's unrounded values, so the index is the same in every unit system; a recomputation from the rounded lines above can differ by 1. It is not an official fire-danger rating, and there is no dryness context: vapour-pressure deficit and topsoil moisture are model values a METAR does not carry. If the report omits one of the three inputs, you get one line naming what is missing instead of an index. At a US point, the section also points to `source: "noaa"` for NOAA's published Haines, grassland and red-flag indices. This replaces the old "not available on the METAR source" note. (`src/handlers/currentConditionsHandler.ts`, `src/server/weatherServer.ts`, `tests/unit/metar-fire-weather.test.ts`, `docs/TOOLS.md`)

### Changed

- **`source: "metar"` with `include_fire_weather: true` no longer prints the "not available on the METAR source" note.** Anything that matched on that text now gets a `Fire Weather` section with an index, or one line naming the missing input. A METAR call without `include_fire_weather` is unchanged, byte for byte. The `include_fire_weather` schema description now names the METAR source and says dryness context comes only from the model path. (`src/handlers/currentConditionsHandler.ts`, `src/server/weatherServer.ts`)

## [1.32.1] - 2026-09-24

The check that keeps an opt-in analytics endpoint off your own network had two gaps. Any IPv6 address, including loopback (`https://[::1]/`), passed it, and so did `localhost` or a `.local` name written with a trailing dot. Both gaps are now closed. Analytics is off by default, so these changes affect only users who set `ANALYTICS_ENABLED=true` and their own `ANALYTICS_ENDPOINT`. No tool output changes.

### Security

- **An IPv6 address in `ANALYTICS_ENDPOINT` is now rejected, as an IPv4 address already was.** Loopback, private, link-local, IPv4-mapped and public IPv6 literals (`https://[::1]/`, `https://[fd00::1]/`, `https://[::ffff:127.0.0.1]/`) all passed before. The old `::1` check could never match, because the URL parser keeps IPv6 addresses in brackets (`[::1]`). The endpoint must now be a domain name, in either address family. A rejected endpoint disables analytics and logs one `Invalid ANALYTICS_ENDPOINT configuration` error at startup. The server keeps running, and no tool is affected. (`src/analytics/config.ts`, `tests/unit/analytics-endpoint-validation.test.ts`)
- **`localhost` and `.local` names with a trailing dot are now rejected like the same names without it.** `https://localhost./` and `https://printer.local./` passed, because the URL parser keeps the trailing dot and the name checks did not match it. Every trailing dot is now removed before the checks, so `localhost..` is rejected too. A public domain written with a trailing dot (`https://analytics.example.com./`) is still accepted. (`src/analytics/config.ts`, `tests/unit/analytics-endpoint-validation.test.ts`)
- **What the check does not do:** it reads only the configured string. A domain name that resolves to a private address is not detected. Detecting that would need a DNS lookup at startup, which would turn a DNS outage into a failed boot.

### Fixed

- **The local analytics guide no longer documents an endpoint the server always rejected.** It showed `http://localhost:3100/v1/events`, which fails both the HTTPS check and the `localhost` check, so the documented local setup could never enable analytics. It also said analytics was on by default, which is false. The guide now lists the endpoint requirements the server enforces. (`docs/analytics/LOCAL_ANALYTICS_GUIDE.md`)

## [1.32.0] - 2026-09-24

Three tool schemas described a server that does not exist: the tool list is the only contract a model reads, and in three places it said something the handlers did not do. `get_weather_summary` now accepts exactly the parameters it declares. `get_weather_imagery` no longer requires a parameter that has a default. `search_location` no longer lets a fractional `limit` turn into an empty answer.

### Added

- **`get_weather_summary` declares a `source` parameter.** `auto` (the default: NOAA in the US, Open-Meteo elsewhere), `noaa` or `openmeteo` selects the source for the summary's current and forecast sections. The summary already honoured this key without declaring it, and its own forecast section tells users to pass `source: "openmeteo"` for a longer horizon, so the remedy it gives is now part of its schema. `metar` and any other value are refused with a validation error before any request, geocoding included; METAR stays on `get_current_conditions`. A forced `noaa` outside NOAA's coverage renders those two sections as unavailable, and the rest of the summary still renders. (`src/handlers/weatherSummaryHandler.ts`, `src/server/weatherServer.ts`, `tests/unit/weather-summary-allowlist.test.ts`, `tests/unit/weather-summary-source.test.ts`, `docs/TOOLS.md`)

### Changed

- **`get_weather_summary` no longer forwards parameters it does not declare.** It passed the caller's whole argument object to every section, so any sub-tool parameter reached its section, although the summary's schema did not list it. The most visible case is `granularity: "hourly"`, which put an hourly table inside the summary: the forecast section is now always daily. `include_normals`, `include_astronomy`, `include_fire_weather`, `include_precipitation_probability`, `include_severe_weather`, `active_only`, `forecast`, `forecast_days`, `radius` and `timeWindow` also stop reaching their sections. Call `get_forecast`, `get_current_conditions`, `get_air_quality`, `get_alerts` or `get_lightning_activity` directly for those options. The summary now forwards the resolved coordinates, `detail`, the unit parameters and `source`, and a test derives that list from the declared schema, so the two cannot drift apart. Output for a call that uses only declared parameters is unchanged. The `tools/list` byte budget is raised for the new parameter: `basic` 13,212 bytes, `standard` 21,186, `full` 31,055. (`src/handlers/weatherSummaryHandler.ts`, `src/config/tools.ts`, `tests/unit/weather-summary-allowlist.test.ts`, `tests/unit/tools-list-budget.test.ts`, `README.md`)

### Fixed

- **`get_weather_imagery` declared `type` as required, although it has a default.** The handler has always used `precipitation` when `type` is absent, and `docs/TOOLS.md` already documented it as optional, but a client that honours `required` made the model choose a type. The schema now declares no required parameter. (`src/server/weatherServer.ts`, `tests/unit/tools-list-budget.test.ts`)
- **A fractional `search_location` `limit` above 5 returned no results.** The value passed the clamp as a float. Providers are always asked for at least 5 results, so a fractional limit below 5 reached them as the integer 5 and worked. Above 5, the float itself was sent, and Nominatim and Open-Meteo reject a non-integer limit with an HTTP 400, so the user saw `No locations found` (live: `limit: 7.5` for "Paris"). The value is now truncated before the clamp and never rejected (`2.5` → `2`, `0.5` → `1`, `50.7` → `50`), and the schema declares `limit` as an integer. Integer limits behave exactly as before. (`src/handlers/locationHandler.ts`, `src/server/weatherServer.ts`, `tests/unit/search-location-fractional-limit.test.ts`, `docs/TOOLS.md`)

## [1.31.5] - 2026-09-23

### Fixed

- **Saved-location lightning coverage lapsed after the first hour.** Pre-warm subscribed saved locations once, at startup, and the idle prune dropped any subscription not queried for an hour — deleting its coverage start, so the next query started cold as if pre-warm had never run. Pre-warm now re-reads the saved list and re-warms every saved location every 30 minutes, an interval derived from the idle threshold, so a saved location keeps its original coverage start for as long as it stays saved. A location saved from another client is picked up on the next refresh, and a removed one stops being watched within about an hour, with no restart. Re-warming an area that is already subscribed sends nothing to the broker and logs nothing at INFO. An unreadable locations file warns once when it becomes unreadable, not on every refresh, and re-warms nothing while it stays so. (`src/server/lightningPrewarm.ts`, `src/services/blitzortung.ts`, `src/index.ts`, `tests/unit/lightning-prewarm.test.ts`)
- **Pre-warm could evict subscriptions, including its own, and could open a second broker connection.** Each saved location subscribes up to nine areas, so six or more saved locations could overflow the 50-subscription limit at startup, and pre-warm then evicted its own earlier locations — and could evict an area a user had queried. Pre-warm now never evicts: a saved location that does not fit is skipped whole, with one warning when the skipped count changes. Queries still evict as before. Pre-warm also no longer calls the connect path while mqtt.js is reconnecting an existing client, which would have orphaned that client once per refresh for the length of an outage. (`src/services/blitzortung.ts`, `tests/unit/lightning-prewarm-service.test.ts`)
- **Issue #81 decided, not changed: pre-warm stays tied to `get_lightning_activity`.** The lightning tool is absent from the default `basic` preset while `get_weather_summary` — which can render the same lightning section — is present, so the summary's lightning starts cold on a default install. That is deliberate. The Blitzortung broker is plaintext, so pre-warm sends every saved location's area to a third party at every startup, whether or not anyone asks about lightning, and the `basic` preset has no `save_location` tool, so few such installs have saved locations to send. To opt in on the default preset, use `ENABLED_TOOLS=basic,+lightning`.

## [1.31.4] - 2026-09-23

### Changed

- **`check_service_status` output text changed in three places — anything that matched on it needs updating.** The both-up headline `✅ All Services Operational` is now `✅ NOAA and Open-Meteo Reachable`; the partial verdict's `… API is operational: … available` line now reads `… API answered, so it is reachable. This does not confirm that … will succeed.`; and every verdict gains a final `**Not checked by this tool:**` line. The per-service sections, the both-down wording, the version and the cache statistics are unchanged. The reasons are under Fixed below.

### Fixed

- **`check_service_status` printed "All Services Operational" after probing two upstreams.** The tool checks NOAA and the Open-Meteo archive host and nothing else, but when both answered it announced that all services were operational and that weather data requests should succeed — a coverage claim it had not earned and a prediction it cannot make. Since the tool description points a model here after *any* weather tool error, a JMA or MeteoAlarm failure came back with a green headline about two unrelated services. The both-up verdict now reads `✅ NOAA and Open-Meteo Reachable` and says plainly that reachability does not confirm every request will succeed. Every verdict — both up, partial and both down — now ends with one plain-text line naming, by provider, each upstream the tool does not check, rendered from a single constant; a new unit test pins that constant against `src/services/`, so a new service file fails the test suite until it is placed. The partial verdict made the same overclaim for the one service that answered — `NOAA API is operational: … are available` — although the probes count a NOAA 404 and an Open-Meteo 400 as up; it now says that service answered and is reachable, and that this does not confirm its requests will succeed. The both-down wording, the per-service sections and the cache statistics are unchanged. The two probes now run concurrently, which halves the worst-case wait from 20 to 10 seconds. (`src/handlers/statusHandler.ts`, `src/utils/serviceStatusCoverage.ts`, `tests/unit/status-handler.test.ts`, `examples/README.md`, `docs/TOOLS.md`, `docs/ERROR_HANDLING.md`, `README.md`)

## [1.31.3] - 2026-09-19

### Fixed

- **`search_location` declared a `limit` bound its implementation could not honour.** The JSON Schema every MCP client reads on `tools/list` said the parameter accepted up to 100, while the handler has always clamped to 50 and returned at most 50 results — with no error and no note. A client that read the schema, asked for 100 and received 50 had nothing in the response to tell it so, because the delivered count is what the response reports. The schema now declares `maximum: 50`, its description reads `1-50`, and `docs/TOOLS.md` states the same bound and says plainly that larger values are clamped rather than rejected. **No tool output changes for any input**: a caller passing more than 50 still receives 50, exactly as before. What changes is what a client believes it may ask for — one that validates against the schema will now stop at 50 instead of sending a value it can never have honoured. A new test reads the three numbers live from the schema and locks them to the handler clamp, so the two cannot drift apart again. (`src/server/weatherServer.ts`, `src/handlers/locationHandler.ts`, `tests/unit/search-location-limit.test.ts`, `docs/TOOLS.md`)

## [1.31.2] - 2026-09-18

### Fixed

- **One MCP client's saved location silently deleted another's.** `LocationStore` cached the parsed `~/.weather-mcp/locations.json` on first read and never refreshed it — `invalidateCache()` had zero callers anywhere in the tree — so every write was "my stale copy plus my change" written back whole. An instance that loaded before another instance's save deleted that save on its next write. No timing was involved: minutes or days apart was enough, and any client with the lightning tool enabled loads the file at startup, so the stale window was the whole session. The cache is gone; the file is read and parsed on every operation and each call returns a fresh object. A save made in one client is now visible to the others on their next call, with no restart. Measured cost of the uncached read: 11.2 microseconds per call on a three-entry file, against a network request per tool call. (`src/services/locationStore.ts`)
- **An unreadable locations file read as "no saved locations" and was then overwritten.** Any failure to read or parse the file — a truncated write, a hand edit with a syntax error, a permissions problem, a path that is a directory — was swallowed and replaced with an empty store, which the next save persisted over the original bytes. "Empty" and "unreadable" are different answers and now render differently: `ENOENT`, and only `ENOENT`, means an empty store, and every other case throws `LocationStoreUnreadableError` from every read and every write, `clear()` included. The message names the path, says the file was not modified, and gives both remedies — repair the JSON, or move the file aside. **The file is never renamed, copied, quarantined or overwritten by the server.** Because the file is no longer cached, a hand repair takes effect on the next call with no restart. A zero-byte file is unreadable like any other: treating it as empty would let a new instance that caught an older one mid-write replace the whole file with one entry. (`src/services/locationStore.ts`, `docs/ERROR_HANDLING.md`)
- **A save that failed to reach disk was still believed by the instance that made it.** The cache was mutated before the write, so after a failed `save_location` the same instance reported the location as saved while the file on disk had never received it. With the cache gone, a failed write leaves nothing behind to believe. (`src/services/locationStore.ts`)
- **A concurrent write could truncate the file, and a reader landing in that window destroyed it.** The store wrote in place with `writeFileSync`, which truncates and then writes; a reader between the two saw zero bytes, failed the parse, and took the reset-to-empty path above. Saves now go to a uniquely named temp file in the same directory, are `fsync`ed, and are `rename`d over the target, so a reader sees the old file or the new one and never a partial. On any failure the temp file is removed and the target is untouched — there is deliberately no fallback to an in-place write. Two contracts come with the rename: **permission bits survive**, so a file you set to `0600` stays `0600`; and **a symlinked `locations.json` stays a symlink**, with its target replaced. The target is resolved by walking the link chain with `lstatSync` and `readlinkSync` rather than with `realpathSync`, which reports the same error for a path that is absent and for a symlink whose target is absent — a dotfile manager or synced folder pointing at a not-yet-created file would otherwise have lost its symlink on the first save. The JSON buffer is written to completion with every return value checked, so a short write under disk pressure or a signal cannot be `fsync`ed and `rename`d in as truncated, unreadable JSON reported as a successful save. (`src/services/locationStore.ts`)
- **`WEATHER_DEFAULT_LOCATION` set to a saved alias was geocoded as a place name when the file was unreadable.** The default-location resolver tried the value as a saved alias inside a bare `catch` and fell through to the geocoder on any failure, so an unreadable file produced weather for wherever Nominatim puts "home" rather than an error. A wrong-place forecast is worse than an error and gives the user nothing to act on. The refusal is now rethrown; every other failure still falls through, so the narrowing did not widen. (`src/utils/locationResolver.ts`)
- **A metadata edit made while a geocoded re-save was in flight was silently overwritten.** `save_location` read the existing entry, then awaited the geocoder on a full re-save by `location_query`, then restored omitted `notes`, `activities`, `description` and `alternateNames` from that pre-await snapshot — so a second client's edit during the network round trip was lost. The merge base is now re-read after the last await and immediately before the write, with no await between the two. (`src/handlers/savedLocationsHandler.ts`)
- **Every running client must be restarted after upgrading for this protection to hold — an older instance still writes from its stale cached copy and will delete saves made by a fixed one.** MCP clients spawn the server at session start, so a rebuild or an upgrade alone is invisible to an already-running session.

## [1.31.1] - 2026-09-18

### Fixed

- **The life-threatening alert banner never reached Guam, the Northern Mariana Islands, the US Virgin Islands or American Samoa on a raw-coordinate request.** The banner's pre-filter used `isInUS` as its geography arm, and that predicate covers CONUS, Alaska, Hawaii and Puerto Rico and nothing else — so a request carrying bare coordinates in any of those four territories returned before any request was made, and a typhoon warning for Saipan or a tsunami warning for Pago Pago could never surface. NWS serves all four from WFOs GUM, SJU and PPG, and `api.weather.gov/alerts/active` answers HTTP 200 at every one of them. A new routing-only predicate, `isInNwsTerritory`, now sits beside `isInUS` with five boxes drawn to the inhabited islands — two for Guam and the southern Marianas, because the union's corner at `15.2 N, 144.8 E` is a measured rejection and the accepted region is not convex there; one for the USVI; and two for American Samoa, because Swains Island is a separate pocket about 350 km north of the Tutuila-Manu'a-Rose band. The same gap ran through a second door: a `city_name` that fell through to the Open-Meteo geocoder carries the ISO territory code rather than `US` (Nominatim and Census both say `US` for these places), so `GU` and `MP` failed the old equality compare too. The country test is now two sets — one whose members settle jurisdiction alone (`us`, `pr`), and one whose members must **also** satisfy the coordinate box (`gu`, `mp`, `vi`, `as`). The split is not tidiness: `MP` names the whole Northern Marianas while NWS accepts only the southern arc, so letting that code decide by itself would have re-opened, through the geocoder, exactly the northern-CNMI request the box was drawn to exclude. Puerto Rico stays in the code-alone set because it lives in `isInUS` rather than the new predicate, and pairing it with the territory box would have dropped the banner for every Open-Meteo-geocoded Puerto Rico request — a coverage fix turned into a coverage regression. `isInUS` itself is **byte-identical**: it backs a rendered NWPS coverage disclosure in `get_river_conditions`, where Puerto Rico is gauged and Guam is not, so widening it would tell a caller in Guam that NWPS covers Guam. Nothing else routes on the new predicate and nothing rendered anywhere derives from it. The Marianas north of Saipan, Wake, Midway and Johnston are outside the bounds NWS accepts an alerts point for, so no banner appears there; the sovereign COFA states are deliberately out of scope. **Absence of the banner is still never an all-clear** — these tools do not report on alerts, and `get_alerts` remains the authoritative answer. (`src/utils/geography.ts`, `src/handlers/criticalAlertBanner.ts`, `tests/unit/geography.test.ts`, `tests/unit/critical-alert-banner.test.ts`, `docs/TOOLS.md`, `docs/ERROR_HANDLING.md`, `README.md`, `CLAUDE.md`)

## [1.31.0] - 2026-09-17

### Added

- **`get_marine_conditions`'s NOAA path now renders the severity marker, the safety line and the legend it never had.** The tool has two render paths — NOAA gridpoint data for the five Great Lakes and the major US coastal bays, Open-Meteo everywhere else — and they disagreed about what a sea-state report contains. The Open-Meteo path printed a marker header and the sea-state description but **discarded the per-rung safety advice entirely**; the NOAA path printed the advice but had no marker, no legend and no period modifiers. So **neither path showed marker, rung name and advice together**: the caller with a marker had to read the tier blurb out of the legend and never saw the per-rung advice, and the caller with the advice had no marker at all. Both paths now obtain the block from one shared pure helper, `formatSeaStateBlock`, whose doc comment states the invariant — neither formatter builds the header, the sea-state line or the safety line itself — so the two cannot drift apart again the way three hand-maintained lists did one release before the taxonomy work fixed them. The NOAA report's **`Safety:` line has moved**: it used to sit at the bottom of the `Wave Conditions` section and now sits in the sea-state block above it, beside the marker and the rung name it belongs with. The NOAA path also gains the `and choppy (short period)` / `with long-period swell (powerful)` modifiers the Open-Meteo path already had, from the same input, and the generated legend in its footer — the legend only, not the Open-Meteo glossary, whose wind-wave, swell and period entries describe fields the NOAA path does not render. A published wave height of `0` now bands as the lowest rung (`Calm`, green, *Ideal for all water activities*) exactly as a displayed `0.0m` does on the other path, and the `Wave Height: Calm or minimal wave activity` fallback is retired: it had folded a real zero and an absent reading into one line that claimed calm seas for a gauge that had published no height at all. An absent height now reads `Current Conditions: Unknown`. Locked by a cross-path parity contract that parses the block out of both reports and compares them field by field, rather than asserting two hand-copied strings. (`src/utils/marine.ts`, `src/handlers/marineConditionsHandler.ts`, `tests/unit/marine-render-parity.test.ts`, `docs/TOOLS.md`, `examples/boating-and-marine.md`)

- **A report with no marine-model cell now says so, and says what to do instead.** Open-Meteo Marine answers HTTP 200 with a null wave height where its model has no cell, so `city_name: "Monterey, California"` — which geocodes to the Monterey County centroid, about 60 km inland — returned a correct but blank `Unknown` report with nothing explaining why a coastal city produced no data. The no-data branch now carries one italic note. For a geocoded place name it explains that a place name resolves to a land centroid while the marine model covers ocean and large-lake water cells only, and suggests passing `latitude`/`longitude` for a point just offshore; for a coordinate request it says the same thing without the resolution clause. It restates neither the resolved place nor its coordinates — the `**Location:**` header already prints both directly above it. It claims **only** what the server actually knows — that the upstream returned no cell, and that the point came from a place name. It does not say the point is on land, how far away the coast is, or where the nearest cell is: this repository holds no coastline geometry, and the roadmap's original phrasing ("within a few km of a coastline") would have been a claim the server cannot compute. Nor does it retry with `cell_selection=sea`, which was measured against four points during design and returned the identical cell every time. Note the wording is "ocean and large-lake water cells", not "ocean": the model was measured to cover Lake Michigan, Lake Superior and the Caspian Sea. The note is withheld from a server-default location even when one carries a place name, because `WEATHER_DEFAULT_LOCATION` reports the same `default` source for a saved alias, a bare coordinate pair and a geocoded name alike — so naming a default's provenance would invent it for a coordinate the user saved by hand. Three separate contracts pin that, one per shape a default comes in. (`src/utils/marine.ts`, `src/handlers/marineConditionsHandler.ts`, `tests/unit/marine-render-parity.test.ts`, `docs/TOOLS.md`)

### Changed

- **The sea-state description is now two sentences rather than one run-on.** `getSafetyAssessment` built its description by concatenating the rung name with a context clause that begins with a capital, so the rendered line read `Very rough Mixed wind and swell conditions.` — and, once the rungs gained the WMO code table's parentheticals, `Smooth (wavelets) Mixed wind and swell conditions.` The separator is now a full stop, applied inside the utility rather than at either render site, so the line reads `Very rough. Mixed wind and swell conditions.` and, with no context clause, `Slight.` Cosmetic and long-standing — the previous release's QA record asked that it be fixed the next time this formatter was opened. Both paths print it under a new `Sea state:` label. (`src/utils/marine.ts`, `tests/unit/marine-render-parity.test.ts`)

## [1.30.1] - 2026-09-17

### Fixed

- **`get_wildfire_info`'s containment bar disagreed with the percentage printed beside it.** The bar drew `Math.round(fire.containment / 10)` cells from the **raw** value while printing `toFixed(0)`, so every containment from 95 to 99 rendered a **full** ten-cell bar — the fire driving the danger assessment and the fire excluded from it, indistinguishable at a glance. The bar is now `Math.floor(shown / 10)` of the **printed** figure, so a full bar means the printed figure is `100%`, an empty bar means it is below `10%`, and each cell is a completed ten percent. The printed percentage itself is byte-identical for every value in range. Locked by the bar-coherence contract in `tests/unit/wildfire-display-coherence.test.ts`, which pins the whole rendered line rather than a prefix — a prefix stopping after `95%` is exactly how the existing assertions were blind to the bar. (`src/handlers/wildfireHandler.ts`, `tests/unit/wildfire-display-coherence.test.ts`, `docs/TOOLS.md`)

- **A fire for which NIFC published no containment rendered `**Containment:** 0% ░░░░░░░░░░` — a fabricated figure on a safety surface.** Ingestion read `attrs.attr_PercentContained || 0`, which collapsed an absent value and a real `0` into the same output; NIFC leaves the field empty for a substantial share of current perimeters. Containment is now parsed once into `number | null` — a finite number in `[0, 100]` passes through, and anything else becomes `null` — and renders as `**Containment:** not reported`, with no percent sign and no bar, because the whole indicator is gated on the value rather than just the number. `0` remains a real reading and still renders `0% ░░░░░░░░░░`. Such a fire **still drives the danger tier as uncontained**, exactly as the old zero-fallback made it: an unknown containment is not evidence of containment. An unusable value is logged once to stderr as a data-quality warning carrying the incident name and the raw value; a plain empty field logs nothing. Locked by the not-reported and zero-is-a-value contracts. (`src/types/wildfire.ts`, `src/handlers/wildfireHandler.ts`, `tests/unit/wildfire-display-coherence.test.ts`, `docs/TOOLS.md`, `docs/ERROR_HANDLING.md`)

- **Out-of-range containment crashed the whole report.** `'░'.repeat(10 - containmentBars)` threw `RangeError` at any containment at or above 105, and `'█'.repeat(containmentBars)` at any at or below −6, so one defective upstream row would have removed every other fire's information from the report. Out-of-range values now take the same path as absent ones and are **not clamped**: a `150` is not a containment percentage, and clamping it would print a figure NIFC never published *and* exclude the fire from the assessment — the less cautious reading of a bad value. Locked by the no-throw contract, which asserts both that the report renders and that the line reads `not reported`, so a future clamp cannot satisfy it. (`src/handlers/wildfireHandler.ts`, `tests/unit/wildfire-display-coherence.test.ts`)

- **The miles figure mapped to two danger tiers at every seam.** Both distance lines converted the **raw** kilometres and printed miles at one decimal — coarser than the kilometre figure beside them — while the tier keys on the **displayed** kilometres. So `5.0 km (3.1 mi)` read EXTREME DANGER and `5.1 km (3.1 mi)` read HIGH ALERT: one printed miles figure spanning two tiers, at each of the three seams. One helper now derives the miles from `displayValue(km, 1)` at **two** decimals, on both the NIFC and FIRMS render sites, using `kmToMiles` from `src/utils/distance.ts` instead of an inline literal. Adjacent displayed kilometres differ by 0.1 km = 0.0621 mi, and a 0.01 mi grid cannot collapse two values 0.062 apart, so the miles figure is an injective function of the displayed kilometres and cannot span two tiers — at every seam, by construction. The kilometre figure is byte-identical, and the two `**Search Radius:**` headers are unchanged (integer source, already finer). Locked by the miles-coherence contract across both render paths. (`src/handlers/wildfireHandler.ts`, `tests/unit/wildfire-display-coherence.test.ts`, `examples/wildfire-awareness.md`, `docs/TOOLS.md`)

## [1.30.0] - 2026-09-11

### Added

- **`get_forecast` falls back to MET Norway when Open-Meteo fails transiently outside the US.** The non-US forecast branch had no catch of any kind, so an Open-Meteo outage failed every forecast outside the United States and stripped the forecast section out of every `get_weather_summary`. It is now the one render path with no fallback that has one. The branch is deliberately the **complement** of the existing NOAA one: NOAA -> Open-Meteo answers *"NOAA does not cover this point"*, a permanent rejection, while Open-Meteo -> MET Norway answers *"Open-Meteo is not answering right now"*. Getting that backwards would fall back on a bad coordinate and hide our own 400 forever while propagating the outage the feature exists to cover, so the guard keys on `isRetryableError` rather than on `instanceof ServiceUnavailableError || instanceof RateLimitError` — the pair reads as the obvious choice and misses the unclassified-network case Open-Meteo maps to a plain retryable `ApiError`. A forced `source: "openmeteo"` still propagates, because the caller named that authority, and there is **no `source: "metno"`**: the tool schema is unchanged. If MET Norway also fails, the **original Open-Meteo error** propagates and met.no's message never surfaces; the catch nests inside the critical-alert banner's own try, so a both-down failure still carries the life-threatening-alert banner exactly as today. met.no publishes no daily product, so daily values are aggregated from its `timeseries` by a pure zero-I/O module, and three properties of that series drive the design — the 1-hour/6-hour step changes partway through at a seam that **moves by location** (h+53 to h+65 when the design was written, h+56 to h+61 when the run verified it, which is why the step is read from the timestamps per entry rather than hard-coded); `next_1_hours` carries no temperature at all, so one rendered column is fed by two upstream sources across that seam; and the final entry carries no aggregation window, so an incomplete trailing day is dropped rather than rendered as whole. Every hourly entry also carries an overlapping `next_6_hours`, so matching each window to the derived step is what keeps a precipitation sum a sum rather than a six-fold overcount. It renders through its **own** formatter, never Open-Meteo's, which hard-codes an Open-Meteo footer — routing met.no through it would misattribute the source and breach CC BY at once — carrying `*Forecast data by MET Norway (CC BY 4.0)*`, a short-horizon disclosure computed from the served day count (met.no publishes about nine days against Open-Meteo's sixteen), a sentence when an hourly request is answered with the daily view, and unit conversion: met.no serves SI unconditionally while Open-Meteo is asked in display units, so this is the only formatter in the file that converts, and it converts before it rounds. `get_weather_summary` does **not** inherit this for free — it substitutes its own argument list rather than forwarding an absent parameter — so the service is threaded explicitly into its forecast section, which is the path a default install actually exercises. All four of met.no's terms-of-service obligations are met: a contact-bearing per-service User-Agent, `If-Modified-Since` conditional requests against the `Last-Modified` it publishes (it serves no `ETag`), coordinates reduced to four decimals before they reach the URL *or* the cache key, and one request per pull with no retry layer anywhere — a 403 is treated as throttled-or-unavailable and never retried, because retrying a throttle is how a throttle becomes a block. Retention and freshness are two separate clocks, so a 304 has a parse to reuse; a 304 with no cached entry is a hard error rather than an empty result. **Every request Open-Meteo answers normally is byte-for-byte unchanged**, verified by hashing rendered output from two separately built trees probed back-to-back across the NOAA, Open-Meteo daily and Open-Meteo hourly paths in both unit systems. (`src/types/metno.ts`, `src/utils/metnoParse.ts`, `src/services/metno.ts`, `src/handlers/forecastHandler.ts`, `src/handlers/weatherSummaryHandler.ts`, `src/server/weatherServer.ts`, `src/config/cache.ts`, `tests/unit/metno-parse.test.ts`, `tests/unit/metno-service.test.ts`, `tests/unit/forecast-metno-fallback.test.ts`, `tests/unit/weather-summary-metno.test.ts`, `tests/unit/critical-alert-dispatch.test.ts`, `tests/unit/critical-alert-summary.test.ts`, `docs/TOOLS.md`, `README.md`, `CLAUDE.md`)

## [1.29.3] - 2026-09-11

### Fixed

- **`scripts/check-doc-versions.sh` validated nine of the sixteen doc count sites `scripts/update-docs-for-release.sh` rewrites, so any site the checker did not list was unguarded.** The checker was a hand-maintained subset of the writer, and five sites in four files — `examples/README.md`, `.env.example`, `docs/testing/TEST_SUITE_README.md` twice and `docs/publishing/PUBLISHING.md` — were managed by neither. Three of those five had already drifted: the test-suite page the README badge links to said 1,070 tests and the publishing checklist said 446, against a real suite of 3,339. Both scripts now read one table, `DOC_SITES` in `scripts/lib/derived-facts.mjs` — **twenty-one sites in eleven files**, thirteen tool-count and eight test-count — which the checker validates and the writer writes from. The table is per-site, not per-fact, and that is the whole mechanism: each row is anchored to its own sentence and must match **exactly once**, so a reworded or duplicated site fails the check instead of escaping it, and the total's rewrite cannot reach a preset count. One pattern per fact applied globally is what put `17 tools` where `6 tools` belonged on the README front page at v1.14.0, unnoticed for fifteen releases. Proven by mutation rather than asserted: with an eighteenth tool injected into `TOOL_NAMES`, all thirteen tool-count rows report the mismatch, one sweep moves all eight tool-count files together, and `docs/TOOLS.md` line 3 goes to 18 while line 5 still reads `6 tools`; a reworded row makes all three verbs refuse with the tree untouched. The writer now validates every row **before** it writes anything, so a reworded site aborts release prep ahead of the version bump rather than half-way through it. Alongside, the three stale hand-maintained test counts are corrected and now managed, `SECURITY.md`'s qualitative coverage claim drops a numeric lower bound it was never going to keep current, and `.env.example`'s preset block — stale since v1.5.0, where it called `basic` five tools and described pre-1.11 memberships — names the real presets. `tests/unit/derived-facts.test.ts` pins all twenty-one rows to their real files, so rewording any one of those sentences now fails `npm test`, not merely the checker. **No tool, parameter or server output moves, and the tool count is 17 before and after.** (`scripts/lib/derived-facts.mjs`, `scripts/check-doc-versions.sh`, `scripts/update-docs-for-release.sh`, `tests/unit/derived-facts.test.ts`, `.env.example`, `docs/testing/TEST_SUITE_README.md`, `docs/publishing/PUBLISHING.md`, `SECURITY.md`, `GOTCHAS.md` G12 retired)

## [1.29.2] - 2026-09-09

### Changed

- **Tool registration and the dispatch moved out of `src/index.ts` into `src/server/weatherServer.ts`, behind `createWeatherServer({ locationStore })`.** The factory returns an **unconnected** `Server` — the caller chooses the transport — and `src/index.ts` is now a thin stdio wrapper that exports nothing and is the only file in the tree that loads `.env`. That is the load-bearing half: the file whose import starts a server is now a file nothing has a reason to import, so reading `TOOL_DEFINITIONS` or the dispatch in-process no longer costs the ceremony `GOTCHAS.md` G61 describes. The factory is **not** a published API — `package.json` has no `exports` map and `main` stays `dist/index.js`, so the path is reachable, unsupported and undocumented until a consumer exists. The sixteen upstream services stay module-level singletons, so two instances in one process share one set of caches, which is what a per-session transport wants and what per-call construction would forfeit. The entry's shutdown reaches them through one named seam, `clearServiceCaches()`, rather than through two exported singletons. `SERVER_VERSION` now comes from `src/utils/version.ts` instead of a second private `package.json` read, which from `dist/server/` would have resolved to a path that does not exist. The three tests anchored to the entry moved their path and lost a transport mock that no longer mocks anything; a new `tests/unit/weather-server-factory.test.ts` drives the factory over `InMemoryTransport` with a real SDK client — the first in-process MCP client here, and the pattern a future transport should copy. **No tool, parameter, description or output moves — the `tools/list` payload and every rendered response are byte-identical, and the tool count is 17 before and after.**

  The module boundary, the unconnected-`Server` contract, the required `locationStore` option and the `VERSION` import are adopted from [@kamiljune](https://github.com/kamiljune)'s fork commit [`1fdeac4`](https://github.com/kamiljune/weather-mcp/commit/1fdeac4ab3a239010e1219760d392d80ba7771be) (`claude/streamable-http-mcp-api-v4ufo9`); the HTTP transport in that commit stays out of scope by agreement with its author. Closes [#95](https://github.com/weather-mcp/weather-mcp/issues/95). (`src/server/weatherServer.ts`, `src/index.ts`, `tests/unit/weather-server-factory.test.ts`, `tests/unit/tool-name-parity.test.ts`, `tests/unit/critical-alert-dispatch.test.ts`, `tests/unit/tools-list-budget.test.ts`, `tests/unit/mqtt-optional.test.ts`, `src/config/tools.ts`, `src/handlers/criticalAlertBanner.ts`, `CLAUDE.md`, `CONTRIBUTING.md`, `docs/ERROR_HANDLING.md`, `docs/analytics/MCP_ANALYTICS_SECURITY_GUIDE.md`, `GOTCHAS.md`)

## [1.29.1] - 2026-09-09

### Changed

- **The release tooling and the stress harness now derive the MCP tool count once, from the source that declares it.** `CLAUDE.md` has said for a long time that `TOOL_NAMES` in `src/config/tools.ts` is the single source of the tool-name set, and `tests/unit/tool-name-parity.test.ts` already pins both `TOOL_DEFINITIONS` and the dispatch to it. The tooling never got that memo. `scripts/check-doc-versions.sh`, `scripts/update-docs-for-release.sh` and `scripts/stress-harness.mjs` each counted a `name: '…' as const` spelling inside `src/index.ts` privately — three independent answers to "how many tools are there", none of them pointed at the declared source, and two of them carrying a comment that named `TOOL_DEFINITIONS` as the source of truth. They agreed on 17, so nothing was wrong; the divergence was latent, and the third copy in the harness was the one neither issue that filed this noticed. All three now call `toolCount()` in the new `scripts/lib/derived-facts.mjs`, which parses the `TOOL_NAMES` block. It parses rather than imports because every import path has a precondition this has none of: `--experimental-strip-types` needs Node 22.6 against a Node 18 floor, and importing the built module needs a build the checker never makes. A fake entry added to the array was shown to move all three consumers to 18 together while the parity test went red and the build stopped compiling. The same module now owns the one parse of the Vitest summary line that the two shell scripts used to do separately — the parenthetical total, plus a `failed` predicate — while each script keeps its own failure posture: the writer still refuses to prepare a release from a red suite, the checker still warns and continues, because documentation can be consistent while the suite is red. One input class changes what the writer writes: on a green suite that *skips* tests, it now records the parenthetical total rather than the passed count, which is the number its own step-9 checker then verifies. The suite skips nothing today. `tests/unit/derived-facts.test.ts` pins the derivation to `TOOL_NAMES` by name, order and count, so the two can no longer drift apart in silence, and a never-called `check_version_in_file` was deleted from the checker. **No tool, parameter or server output moves, and the tool count is 17 before and after.** (`scripts/lib/derived-facts.mjs`, `scripts/check-doc-versions.sh`, `scripts/update-docs-for-release.sh`, `scripts/stress-harness.mjs`, `tests/unit/derived-facts.test.ts`, `GOTCHAS.md`)

### Fixed

- **`scripts/lib/derived-facts.mjs` threw on a Windows checkout, taking `npm test` down with it.** The block anchor that locates `TOOL_NAMES` matched a bare `\n`, and this repository declares no `.gitattributes`, so an ordinary clone under `core.autocrlf=true` gets CRLF line endings and `parseToolNames` threw `TOOL_NAMES block not found`. The reach is wider than the shell scripts a Windows contributor could not run anyway: `tests/unit/derived-facts.test.ts` reads the real `src/config/tools.ts` back through `toolNames()`. The `grep -cE` derivation this module replaced counted lines and was line-ending agnostic, so centralizing the parse is what introduced the dependency. The anchor now reads `\r?\n`; the entry regex needed no change, its `\s*` already absorbed the `\r`, which is why the one literal `\n` was easy to miss. A CRLF case pins it. (`scripts/lib/derived-facts.mjs`, `tests/unit/derived-facts.test.ts`, `GOTCHAS.md` G87)

- **The README's default-preset sentence claimed the server exposes 17 tools with no configuration; it exposes six.** `TOOL_PRESETS.basic` holds six entries, `docs/TOOLS.md` has said six all along, and the sentence's own list names six — one plus five. The release writer authored the error: `git log -L` on that line shows `1e960b9` (v1.11.0) writing `6 tools` correctly and `db84d03`, an automated `chore: Release v1.14.0` commit, replacing it with `17 tools`. The mechanism is the writer's README pattern, which substitutes the derived count for every `N tools` occurrence in the file — the block's only global replacement, and it cannot tell a preset count from a total. The front page stated a falsehood for every release from v1.14.0 to v1.29.0 and no check caught it, because `check-doc-versions.sh` validates only the first `N tools` occurrence in the file. The sentence now names the `basic` preset instead of a number, which puts the site permanently out of the writer's reach rather than leaving a `6 tools` for the next release to overwrite again. Every remaining `N tools` occurrence in the README states the total and still reads 17. (`README.md`)

## [1.29.0] - 2026-09-08

### Added

- **A NOAA hourly forecast now says what kind of product it is, and points at the faster alternative.** `source: "auto"` routes on geography alone — `isInUS` decides, and granularity is not a term in that decision. That is fine for a day-ahead question and misleading at hourly resolution, where NOAA and Open-Meteo can disagree enough to change what someone does. The case that prompted this: during an active thunderstorm with lightning 10.5 km out, `get_forecast` auto-routed to NOAA and returned 56% and 32% for the next two hours, while the same tool with `source: "openmeteo"` returned 20% and 16% — and a future-radar cross-check agreed with the second. Both numbers are honest. NOAA's gridded probability is human-adjusted over the whole grid box on the forecaster's publish cadence; Open-Meteo's comes straight off the model on the model's own faster cadence. The tool was picking one silently. Every NOAA hourly response now carries one line, above the horizon disclosure and below `**Showing:**`:

      *NOAA's hourly forecast is a human-adjusted grid product: its precipitation probability is a chance over the whole grid box, republished on the forecaster's cadence rather than the model's. For a faster-cadence model view use source: "openmeteo".*

  The routing itself is unchanged — this discloses the choice, it does not re-route, add an upstream call, or add a tool parameter. It is deliberately **not** gated on `detail`, for the same reason the horizon lines beside it are not: what the upstream product *is* does not vary with verbosity. NOAA **daily** gets no such line, because the daily product is the forecaster's own on a cadence that suits a day-ahead question and nothing about it misleads. The line renders only inside the NOAA formatter, never beside the routing predicate, so it cannot appear over Open-Meteo data — the US bounding boxes overrun the border, and Toronto, Vancouver and Windsor all route to NOAA, get rejected, and fall back to Open-Meteo. Pinned on all five paths, including that fallback, by `tests/unit/forecast-noaa-source-note.test.ts`, and read live at Washington DC (present hourly, absent daily) and Toronto (absent) in both unit systems. Nothing in the tool schema changed, so the `tools/list` payload every client loads on every turn is byte-identical. (`src/handlers/forecastHandler.ts`, `docs/TOOLS.md`, `README.md`, `tests/unit/forecast-noaa-source-note.test.ts`)

### Fixed

- **The publish-time line on a US forecast had never once rendered, and now does.** The `**Updated:**` header line existed in the code from the beginning, but `formatNOAAForecast` gated it on `forecast.properties.updated`, a field the live National Weather Service forecast API does not publish and, as far as this project has ever observed, never did. What the wire publishes is `updateTime`. The properties key set is exactly `elevation, forecastGenerator, generatedAt, periods, units, updateTime, validTimes` on both the daily and the hourly product, verified live across four NWS offices. So for the project's whole history a US forecast header was four lines with no publish time at all, and a grid could be hours stale with nothing saying so — one probe found a grid six hours forty-six minutes old, and the session that prompted this work watched a NOAA grid not refresh across 35 minutes. A US forecast at either granularity now carries the time NOAA reports:

      **Updated:** Sep 8, 2026, 1:33 PM

  This is a fix to behaviour that was already broken in production rather than a newly reachable path: the guard was load-bearing and silently false the day it was written, because the type declaration claimed a required field the wire never sent and no runtime validation existed to notice. Both fields are now declared optional, per the standing convention that every field of a third-party response is optional. **NOAA daily output gains a line**, and so does the forecast section of `get_weather_summary`, which renders through the same formatter; the hourly line above is separate and the summary never requests hourly. Every Open-Meteo path is untouched, confirmed by a byte-identity sweep against the previous release across ten live probes in both unit systems, where the diff set was exactly these two lines with no deletions anywhere. Nothing in the suite could see this before: all four NOAA forecast fixtures supplied the dead field, so the swap was byte-identical in tests and changed in production. Those fixtures now carry only what the API sends, and `tests/unit/forecast-noaa-updated-line.test.ts` pins both the render and the absent-field case. (`src/types/noaa.ts`, `src/handlers/forecastHandler.ts`, `docs/TOOLS.md`, `README.md`, `examples/`, `tests/unit/forecast-noaa-updated-line.test.ts`, `tests/integration/almanac.test.ts`)

## [1.28.1] - 2026-09-08

### Changed

- **The `tools/list` payload is 23-26% smaller, and no tuned guidance left with it.** Every MCP client puts that payload into model context on every turn, so it is a standing cost on every request, and nothing measured it. The default install now pays **12,987 bytes** instead of 17,458 (~4.4k -> ~3.2k tokens); `standard` **20,961** instead of 26,917; `full`/`all` **30,836** instead of 40,254 (~10k -> ~7.7k tokens). Tool-level description text fell 39%.

  What left was text the schema already carried or the first call demonstrates: the location instruction restated on all eleven location-based tools (the four location parameters carry it), the `(global coverage)` tag where a routing clause already said where the tool works, the seven unit overrides restating their own enums, and lists of the fields a result will contain - the pollen species, the river crest history, the FIRMS radiative-power figures, the twilight kinds. All of it is in [`docs/TOOLS.md`](docs/TOOLS.md), which is where per-tool detail belongs.

  What stayed, deliberately: every routing cue and sibling cross-reference, every `SAFETY-CRITICAL` tag, and every coverage caveat - including the ones that share a sentence with a removed output list, such as `no official flood-stage thresholds exist for model data` and `no fire names or containment exist in satellite data`. A clause that discloses what a source *cannot* tell you is not an output enumeration.

- **The error-handling pointer moved to `check_service_status`.** Four tools each carried a clause telling the model to call the status tool on error. A model reads every enabled tool's description, so one pointer reaches it - and on an `ENABLED_TOOLS` list without the status tool, those clauses pointed at a tool the model could not call. `check_service_status`'s own description now says plainly that it is the tool to call after any weather tool returns an error, and [`docs/MCP_BEST_PRACTICES.md`](docs/MCP_BEST_PRACTICES.md) shows the single-pointer form as the pattern.

### Added

- **`TOOLS_LIST_BYTE_BUDGET` and a test that enforces it.** `src/config/tools.ts` now carries a ceiling for the `basic` and `full` presets, each the measured payload rounded up to the next 1,000 bytes, so growth past one is a deliberate edit of that file rather than a description that quietly grew. `tests/unit/tools-list-budget.test.ts` asserts the budget in-process, pins the sixteen tuned guidance phrases the trim had to protect (four of them by exact count), and fingerprints every tool's parameters, enums, defaults and `required` list against `main` - so an accidentally removed parameter fails the gate. Sizes throughout are UTF-8 bytes.

### Fixed

- **`get_alerts` no longer implies Japan's warnings arrive over CAP.** They do not - JMA publishes the H27 disaster-prevention XML schema, which is why it has its own service. Also: `README.md` said the default configuration exposes 17 tools directly above a list of the six it actually exposes, and `search_location`'s description read as an instruction to geocode before every weather call, when every location-based tool accepts `city_name` and geocodes it itself.

Measurement, and the rule that a tool description should describe what JSON Schema cannot express, are adopted from [@divot](https://github.com/divot)'s fork commit [`cc5c401`](https://github.com/weather-mcp/weather-mcp/commit/cc5c401) (`codex/compact-tool-definitions`). Closes [#94](https://github.com/weather-mcp/weather-mcp/issues/94).

## [1.28.0] - 2026-09-04

### Added

- **A life-threatening weather alert is now surfaced before the answer, not behind another tool call.** Someone calling `get_forecast` during a tornado warning was told nothing about it: alerts live behind `get_alerts`, and nothing in a forecast response told the reading model to go and look. `get_forecast`, `get_current_conditions` and `get_weather_summary` now put a banner in the **first bytes** of the response — above the location line and the heading — whenever the National Weather Service has a life-threatening alert active for the requested point, and then answer the question as asked.

  **The banner is a positive assertion only, and this is load-bearing.** These tools do not report on alerts and nothing in their output claims they do; a failed lookup omits the banner silently rather than printing a "could not check" note, because a note that appears during every upstream hiccup teaches readers to ignore the slot. Absence therefore means only that this feature had nothing to add — never that nothing is active. `get_alerts` remains the tool that answers that question, under full contract rules, and the docs say so at every site the banner is described.

  **The gate is deliberately narrow and was calibrated against the live national feed before shipping** (2026-09-03). It fires on CAP `severity: Extreme` **and** `urgency: Immediate` **and** `certainty` of Observed or Likely, or on an official `response` of `Evacuate`. Over the archive window available at calibration: **136 of 159 Tornado Warnings fire**, and **0 of 500** Severe Thunderstorm Warnings, **0 of 500** Special Weather Statements and **0 of 500** Flash Flood Warnings do. The 23 Tornado Warnings that do not fire are NWS's own cancellation messages, which carry `urgency: Past` — a cancelled warning is never bannered. The thresholds live in `src/config/displayThresholds.ts`, beside `thermalStress`, so re-calibration is a config change rather than a code change.

  **Only four upstream fields are ever rendered** — the event name, the issuing office, the expiry and the recommended action — each sanitized (control characters, backticks, and bidi and zero-width formatting characters stripped, whitespace collapsed, capped at 120 characters — counted by character, so the cut never splits a surrogate pair) with `response` validated against NOAA's nine CAP literals. The alert's own `headline`, `description` and `instruction` never reach the output in any form: the banner carries an imperative line addressed to the reading model, so an upstream field able to break out of its clause and continue the sentence would be a prompt-injection surface, trusted publisher or not. Verified against a real archived Tornado Warning whose `instruction` reads "TAKE COVER NOW! …" — none of the three prose fields appears anywhere in the rendered output. Every clause is all-or-nothing: an absent or unparseable expiry drops the whole `in effect until` clause rather than rendering a partial value.

  **United States only in this release**, via NOAA — the only upstream publishing the full CAP quadruple matched to a true point server-side. It is gated on the *location*, not the source, so a US airport queried with `source="metar"` gets the banner and an international point never does. `get_weather_summary` renders it **once**, above its own header, rather than once per section. Output with no active life-threatening alert is byte-identical to before: verified base-versus-branch by md5 across ten probes — all three tools at a US and a non-US point in both unit systems — run back-to-back with a positive control on each side, and re-run against the final shipped code rather than only against the first cut. (`src/utils/criticalAlert.ts`, `src/handlers/criticalAlertBanner.ts`, `src/utils/locationResolver.ts`, `src/config/displayThresholds.ts`, `src/handlers/forecastHandler.ts`, `src/handlers/currentConditionsHandler.ts`, `src/handlers/weatherSummaryHandler.ts`, `src/index.ts`)

  This cannot *force* an assistant to report anything — MCP tool results are content, not control flow. It makes the warning structurally hard to miss; it does not guarantee the model leads with it.

## [1.27.1] - 2026-09-03

### Fixed

- **A cold-cache JMA 304 no longer reports itself as malformed XML.** `validateStatus` admits an HTTP 304 on the alert-index revalidation because a 304 with zero bytes is the normal success case — but only when a cached parse exists to serve. With no cached entry, the empty body used to fall through to the parser, which reported `JMA index is not well-formed XML`: an accurate description of our own empty string and a wrong one of what happened, pointing a reader at JMA's feed rather than at the intermediary in front of it. No `If-None-Match` is sent on a cold pull, so a conforming origin cannot answer 304 at all; an intermediary can. The cold-cache case now throws a fixed `JMA alert index revalidation returned no content` before reaching the parser and logs it structurally. This is an error-path change on a request shape normal operation cannot produce, and it cannot change a rendered weather answer. (`src/services/jma.ts`)

- **A dead, backwards-described branch in the Japanese warning-area loader is removed.** Its rejection handler carried an `instanceof JmaAreaDataUnavailableError` check that could never run — `.then(onFulfilled, onRejected)` does not route a throw from `onFulfilled` into `onRejected` (only `.then(onFulfilled).catch(onRejected)` does) — and the comment beside it claimed the opposite, misdescribing the control flow for the next reader. The branch and comment are replaced with one describing what the handler actually sees: a rejection of the `import()` itself. No behavior changes. The branch was inert even if reached — it rethrew without logging — so nothing could observe it in place; the test added alongside pins the empty-array guard to a single `logger.error` call, and against the code without the branch, rewiring the loader so that guard's throw *does* reach the handler turns that test red. It locks the removal rather than certifying the branch beforehand. (`src/utils/jmaAreaResolver.ts`)

## [1.27.0] - 2026-09-03

### Added

- **`get_alerts` now covers Japan without a key.** A Japanese location previously reached official warnings only through the optional `GOOGLE_WEATHER_API_KEY`, which needs a Google Cloud billing account with a card on file — the last tier-one jurisdiction where a free national authority publishes warnings and this server did not read them. Japan now routes to the **Japan Meteorological Agency's own disaster-prevention XML feed**, ahead of the Google branch, so a Japanese request never contacts Google, key or no key. Every other branch is unchanged: NOAA, MeteoAlarm and Google output is **byte-identical** to before (verified base-versus-branch, back-to-back, with the key injected into both sides).

  Warnings are matched to your point by **JMA warning area**, not to the whole country. A committed geometry artifact holds the 143 class10 areas JMA publishes warnings for, generated from JMA's own map data by `npm run generate:jma-areas` and loaded lazily at one call site, so a server that never answers a Japanese request never pays for it. Each warning renders its **Japanese name exactly as published** with an English gloss beside it where the term is known, its JMA tier — Emergency Warning (特別警報) / Warning (警報) / Advisory (注意報) — and the qualifying condition where JMA supplies one. An unknown warning code degrades to "Japanese name, no English" and is never dropped.

  **The documented endpoint every prior plan named is dead**, and finding that is why this works at all. `bosai/warning/data/warning/<office>.json` answers HTTP 200 and parses cleanly, which is why three earlier probes accepted it — but a sweep of all 58 offices found none updated since **May 2026**, while a sibling endpoint on the same host stayed current and the live XML feed carried 6,734 warning bulletins in the same seven days. The feed this ships against is the official one, and the index is revalidated with `If-None-Match`, which returns 304 with zero bytes.

  **Nothing here reports an all-clear it cannot support.** Five states each render their own sentence and none of them shows a ✅: the point falls inside no published warning area; the area has no issuing office; no current bulletin was found for the office; and — the one this design is built around — the area resolved from the committed geometry does not appear in the office's own bulletin, meaning the artifact has drifted from the live feed. That check runs on every request at no cost, and it is the only mechanism here that would catch the feed going quiet while still answering 200. The fifth is coherence: where a caveat above the result already says the feed may not be the current picture — the newest bulletin nationwide is unusually old, its timestamp is unreadable, or entries in the index could not be identified and so might be newer bulletins for this very office — an area carrying nothing is reported as *unconfirmed* rather than clear. A caveat and a ✅ in one output are two claims, and the ✅ is the one a reader acts on. A trimmed index is deliberately not in that set: the scan is newest-first, so what the cap dropped is older than what was used and cannot be hiding a newer bulletin. Warnings that **are** in force still render as ⚠️ beside any caveat — the doubt is about completeness, never about what was found. A **lifted** warning (`解除`) and JMA's explicit quiet marker (`発表警報・注意報はなし` — how an office says an area currently carries nothing) are not rendered as active, and a status this server does not recognise is shown *with* its status text rather than silently dropped.

  Verified live against all 58 offices: every office lists every one of its warning areas in its current bulletin, so the drift check cannot misfire on an area that simply has nothing in force. (`src/services/jma.ts`, `src/utils/jmaParse.ts`, `src/utils/jmaAreaResolver.ts`, `src/utils/jmaWarningNames.ts`, `src/types/jma.ts`, `src/data/jmaAreas.ts`, `scripts/generate-jma-areas.mjs`, `src/handlers/alertsHandler.ts`, `src/handlers/weatherSummaryHandler.ts`, `src/utils/pointInPolygon.ts`, `src/config/cache.ts`, `src/index.ts`)

### Security

- **The one moderate `qs` advisory carried since v1.25.18 is still carried, and still not reachable from this server.** `npm audit` reports `qs` 6.15.3 — GHSA-x5fp-wj9c-mxmx (array-limit bypass via bracket-key comma parsing) and GHSA-4mjr-xmp4-gh2g (denial of service via an attacker-controlled `isBuffer`) — reached only as `@modelcontextprotocol/sdk` → `express` → `body-parser`. This server speaks stdio and constructs `StdioServerTransport` and nothing else, so the SDK's HTTP transport — the only thing that would ever parse a query string — is never instantiated. **This release changes no dependency:** `package-lock.json` is byte-identical to v1.26.0, and `package.json` gains only the `generate:jma-areas` script. The patched `qs` 6.16.0 was published on 2026-08-29, so npm's seven-day `min-release-age` cooldown declines to install it until **2026-09-05**; `npm audit fix` produces no lockfile change at all until then. The bump remains a follow-up `chore:` commit rather than a reason to switch off the guard that exists to catch the freshly-published-and-compromised case. This project's release gate is "no high or critical vulnerabilities", which this release meets. (no files changed)

## [1.26.0] - 2026-09-02

### Added

- **`get_river_conditions` now answers Great Britain with observed river levels instead of modeled discharge.** A British caller previously got GloFAS v4 output — cubic metres per second on a ~5 km model grid, under an explicit caveat that it is *"not gauge observations"*. That is the honest best answer for most of the world and the wrong one here, because the Environment Agency publishes **observed 15-minute river levels** from a dense real gauge network, keyless, under the Open Government Licence v3. `source: "auto"` now routes Great Britain to that network, and a new `source: "ea"` forces it anywhere. NWPS and GloFAS output is **byte-identical** to before (verified base-versus-branch, both unit systems, back-to-back).

  What a report returns: each gauge's observed level, the basis that level is measured from, the published typical range where one exists, a plain position report against that range, the observation age, and the count of every river gauge found. There is **no forecast** — this API publishes observations only — and **no flood categories**, because the Environment Agency publishes none on this API; `typicalRangeHigh` is a normal-conditions reference and is never presented as a flood threshold.

  **Coverage is "the EA river-gauge network", never "England".** A station is reported when the Agency publishes a river name for it, which makes the claim true by construction rather than by drawing a border: the River Tweed at Sprouston is in Scotland and is correctly included, while the tide gauges at Leith are correctly excluded. A point the Agency does not monitor and a point where it monitors only tidal stations produce different messages, and neither is an all-clear.

  Three details that are easy to get wrong and were settled against the live API rather than its documentation. **A third of gauges publish only in `mAOD`** — a water-surface elevation above Ordnance Datum, not a river depth — so every level states in words what it is measured from; 21 of the 68 gauges around York are in this case. **The typical range belongs to a station's `Stage` measure**, so a station publishing only a `Tidal Level` measure shows its level with no range at all, rather than inviting a comparison against a range that does not describe it. And **the level and the range are banded after conversion and rounding**, so the words and the figures cannot disagree at an edge in either unit system.

  One national bulk readings pull (4,106 readings, 1.3 MB) is cached for 15 minutes and serves every British query, rather than one request per station. Typical ranges are fetched for the nearest five gauges only and cached for 24 hours — carrying the threshold fields alone, never a reading, so a day-old level can never be served as current. Cold requests measured 8.1–11.1 s; warm requests are instant. (`src/services/environmentAgency.ts`, `src/utils/eaGauges.ts`, `src/utils/geography.ts`, `src/handlers/riverConditionsHandler.ts`, `src/types/environmentAgency.ts`, `src/config/cache.ts`, `src/index.ts`)

### Security

- **A high-severity advisory that appeared after v1.25.18 shipped is cleared, without disabling the cooldown guard.** `npm audit` began reporting `fast-uri` 3.1.5 as **high** — GHSA-5jgf-p345-68v8 (host confusion via skipped IDN canonicalization on scheme-relative references), GHSA-f65p-4m7j-42xc and GHSA-fph4-wmhf-6fwf (server-side request forgery via malformed IPv6 normalization and via repeated hostname percent-decoding), and GHSA-jqff-g426-hqxp (host confusion via percent-encoded scheme normalization) — reached as `@modelcontextprotocol/sdk` → `ajv` → `fast-uri`. This project's release gate is "no high or critical vulnerabilities", so the gate was red on `main` until this commit. **`fast-uri` is pinned to 3.1.6 through an `overrides` entry**, which is the first exact pin this package has carried. 3.1.6 was published on 2026-08-23, is ten days clear of npm's seven-day `min-release-age`, and sits outside the vulnerable range `3.0.0 - 3.1.5` — so the advisory clears today rather than waiting on 3.1.7, which was published on 2026-09-02 and which the cooldown declines until 2026-09-09. Taking 3.1.7 would have meant either waiting a week with a high open or switching off the guard that exists to catch the freshly-published-and-compromised case; pinning the older patched release needs neither. `npm ci` from the committed lockfile resolves 3.1.6, so the published build gets the fix. The one moderate `qs` advisory v1.25.18 documented is **unchanged and still carried**: `qs` 6.16.0 clears its own cooldown on 2026-09-05 and remains due as a separate `chore:` bump. (`package.json`, `package-lock.json`)

## [1.25.18] - 2026-09-02

### Fixed

- **A forecast request longer than NOAA publishes no longer looks like it was answered in full.** `get_forecast` accepts `days` from 1 to 16, but NOAA's own products are shorter: at a US point it publishes 14 day/night periods — 7 daytime days — and 156 hourly periods, about 6.5 days. The handler sliced to what was asked and rendered what NOAA sent, with nothing marking the difference, so `days: 7`, `days: 10` and `days: 16` at Memphis produced **byte-identical output**. The observed harm was a model titling a 7-row table "the next ~10 days" because nothing in the response contradicted it, while the full 10 days were obtainable all along. The NOAA path now renders one line after `**Showing:**` when — and only when — the request exceeded what NOAA returned:

      *NOAA publishes a 7-day forecast; showing all 7 of the 10 days requested. For a longer horizon use source: "openmeteo".*

      *NOAA publishes 156 hours (about 6.5 days) of hourly forecast; showing 48 of the 168 hours requested. For a longer horizon use source: "openmeteo".*

  Every number is read from the response rather than from a constant, so if NOAA ever extends either product the line reports the new figure with no code change, and the day count comes from `isDaytime` rather than from a period count or a calendar-date count — a "Tonight"-first response spans 8 dates while carrying 7 named days. **The hourly display-cap note has also stopped overpromising**: it used to end "Use detail="full" for the full 7-day hourly forecast", which the source cannot deliver for any `days` of 7 or more, and now reads "Use detail="full" for all 156 hours NOAA published" whenever the horizon line is also showing. Nothing else about the report moves: `**Showing:**`, the period blocks and the attribution footer are untouched, and the line is deliberately **not** gated on `detail`, because the horizon is a fact about the upstream product rather than a verbosity setting — so `get_weather_summary`'s forecast section discloses it identically at its own default detail and at an explicit `standard`. **The default hourly request on the NOAA path gains one line** (`days` unset means 7, and 168 hours is more than NOAA's 156); every Open-Meteo request, every NOAA daily request with `days` up to 7, and every NOAA hourly request with `days` up to 6 are byte-identical, confirmed md5-for-md5 against the previous release across 15 live probes. The server never routes around the shortfall — it does not silently switch you to Open-Meteo, reject the request, or stitch two providers into one table; it tells you what happened and names the parameter that gets you the rest. The `get_forecast` tool schema has disclosed `1-7 for US NOAA` since before this fix; the summary tool's schema and the user docs now say the same. (`src/handlers/forecastHandler.ts`, `src/index.ts`, `docs/TOOLS.md`, `README.md`, `tests/unit/forecast-noaa-horizon.test.ts`)

### Security

- **One moderate advisory is knowingly carried into this release, and it is not reachable from this server.** `npm audit` reports `qs` 6.15.3 — GHSA-x5fp-wj9c-mxmx (an array-limit bypass via bracket-key comma parsing) and GHSA-4mjr-xmp4-gh2g (a denial of service via an attacker-controlled `isBuffer`) — reached only as `@modelcontextprotocol/sdk` → `express` → `body-parser`. **Nothing in this package loads it.** The server speaks stdio and constructs `StdioServerTransport` and nothing else, so the SDK's HTTP transport, the only thing that would ever parse a query string, is never instantiated; `qs` is dead weight in the dependency tree rather than code on a request path. The patched `qs` 6.16.0 satisfies every version range in that chain, but it was published on 2026-08-29 and npm's seven-day `min-release-age` cooldown declines to install a package that young, so `npm audit fix` produces no lockfile change at all. The bump is deliberately **left for a follow-up `chore:` commit** once the cooldown clears, rather than forced in by switching off the guard that exists to catch exactly the freshly-published-and-compromised case. This project's release gate is "no high or critical vulnerabilities", which this release meets. Recorded here rather than left in a terminal so that anyone running `npm audit` against the published package finds the reasoning instead of a surprise.

## [1.25.17] - 2026-09-01

### Fixed

- **A value Open-Meteo could not provide no longer renders as a number it never sent.** Open-Meteo returns JSON `null` for any current-conditions, air-quality, marine or geocoding scalar it cannot model at a point — ammonia over most of North America, the wave peak periods at Sydney Heads, elevation for some geocoder hits — and the render guards in four tools tested `!== undefined`, which a `null` passes. What a null became depended on which arithmetic it reached: `get_air_quality` printed **`US Air Quality Index: 0 (Good)`** — a fabricated all-clear — for a null US AQI, printed `**Ammonia (NH₃):** N/A` for a null ammonia reading, and **failed the whole call** on a null aerosol optical depth; `get_current_conditions` on the Open-Meteo path printed `**Dewpoint:** 0°F` and `**Pressure:** 0.00 inHg`; `get_marine_conditions` printed `**Peak Period:** N/A`; and `search_location` printed `**Elevation:** nullm (0ft)`. **Each of those lines is now omitted** — the report says nothing rather than something false — and the rest of the report is unchanged. Two of the null cases were observed live on the day of the fix (ammonia at Denver and Toronto; both peak periods at Sydney Heads and in the mid-Atlantic) and the committed `examples/boating-and-marine.md` and `examples/wildfire-awareness.md` captures were refreshed to show the line gone; the remaining cases are possible under Open-Meteo's null-for-absent contract and are pinned by unit tests rather than a live probe. The `get_weather_summary` composite goes through the same current-conditions and air-quality formatters, so it inherits the fix; the NOAA and METAR paths never read these fields and are byte-identical before and after. Underneath, every Open-Meteo `current.*` scalar and the geocoding `elevation`/`population` fields now declare `number | null` as the wire sends it, so the compiler enumerates the guard sites — widening the types alone produced 46 errors in exactly the four handlers above and 0 elsewhere, and the sweep was complete when that count reached 0. **A null does not print a placeholder** — no `N/A`, no `—`: for these optional readings an absent line already means "not reported", and a placeholder row would suggest the value was requested and refused, which is not what Open-Meteo's null means. (`src/types/openmeteo.ts`, `src/services/geocoding.ts`, `src/handlers/airQualityHandler.ts`, `src/handlers/currentConditionsHandler.ts`, `src/handlers/marineConditionsHandler.ts`, `src/handlers/locationHandler.ts`, `tests/unit/marine-null-scalars.test.ts`, `tests/unit/search-location-handler.test.ts`, `tests/unit/air-quality-forecast.test.ts`, `tests/unit/current-conditions-global.test.ts`)

## [1.25.16] - 2026-09-01

### Fixed
- **A 0.6 m sea no longer carries the marker its own legend defines as *Extremely dangerous*.** `get_marine_conditions` printed the coloured severity marker in its `Current Conditions` header from a four-arm ternary that knew four of the nine sea-state names and fell through to 🟤 for the rest — so a 0.6 m sea (the advice the scale attaches to it — printed as `**Safety:**` on the NOAA path — is *"Good conditions for most activities"*), a 20 m sea and a failed fetch all rendered 🟤, which the legend at the foot of the same report defined as `High (>9m): Extremely dangerous`. Rung by rung the markers ran 🟢 🟢 🟤 🟡 🟡 🟠 🔴 🟤 🟤. The legend's ranges (`Calm (0-2m)`, `Moderate (2-4m)`, …) matched no rung the code has ever had, it had no row for two of the rungs, and on three rungs the header word and the wave line beneath it named different sea states — `## 🟡 Current Conditions: Moderate` above `1.5m (4.9ft) (Slight)` was visible in the committed `examples/boating-and-marine.md`. Underneath, the rung names sat one row below WMO Code Table 3700 from 0.1 m up: 0.5–1.25 m was called `Smooth` where the table says `Slight`, and the ≥14 m rung was `Very High` where the table says `Phenomenal` — a name `docs/TOOLS.md` had promised and no code path produced. **One table now holds the scale**: nine rungs at the same nine thresholds, named with the code table's own terms (`Calm`, `Smooth (wavelets)`, `Slight`, `Moderate`, `Rough`, `Very rough`, `High`, `Very high`, `Phenomenal` — read from NOAA/NODC's transcription of table 3700 and the UK Met Office's coast-and-sea glossary, which agree on every name and bound) and grouped into five severity tiers, and the header marker, the header word, the wave-line category and the legend all derive from it. The legend's five rows are generated with the true combined range per tier (`🟢 Calm / Smooth (wavelets) / Slight (0–1.25 m)` … `🟣 Very high / Phenomenal (≥9 m)`); rung by rung the markers now run 🟢 🟢 🟢 🟡 🟠 🔴 🔴 🟣 🟣 — monotonic, driven against the built dist at every threshold and a band either side; a report with no wave-height data shows ⚪, a non-severity marker with its own legend line, instead of the top tier's colour; and 🟤 is retired, so an old report cannot be read against the new key. Adding a rung without a severity is now a build error rather than a silent colour: the sea-state `level` is a union derived from the table, and deleting the tier from one rung produces `TS2741`. **The thresholds and the advice attached to each threshold are unchanged** — a 0.6 m sea still carries *"Good conditions for most activities"* (printed as `**Safety:**` on the NOAA path; the Open-Meteo path has never printed the per-rung advice); only its name (`Slight`) and its marker (🟢) moved, and every seam locked in v1.25.6 still holds. The lowest rung covers WMO codes 0 and 1 together, because a height printed to one decimal cannot tell a glassy sea from a rippled one, and is named `Calm`. **The NOAA Great Lakes and coastal-bay path inherits the corrected name on its wave line** — `0.6m (2.0ft) (Slight)` where it printed `(Smooth)` — because both paths call the same band function; it gains no marker and no legend, and that parenthetical is the only line of its output that changed, confirmed byte-for-byte against the branch base. An exact boundary height (a printed `4.0 m`) stays in the higher rung, the cautious side, where WMO's coding rule assigns it to the lower code; `docs/TOOLS.md` now says so. (`src/utils/marine.ts`, `src/handlers/marineConditionsHandler.ts`, `tests/unit/marine-band-rounding.test.ts`, `tests/unit/marine-sea-state-taxonomy.test.ts`, `examples/boating-and-marine.md`, `docs/TOOLS.md`, `README.md`)

### Changed
- **Dependencies** — `axios` ^1.19 → ^1.20 and `fast-xml-parser` 5.11.0 → 5.11.1 (Dependabot #92, #93); development-only bumps to `@types/luxon` and `@types/node` (#91). No behaviour change.

## [1.25.15] - 2026-09-01

### Changed

- **The seventeen tool names are now declared once, so the `ENABLED_TOOLS` type guard can no longer omit a tool the type knows.** They previously appeared twice in `src/config/tools.ts` — as the `ToolName` union and again, 240 lines below, as a `validTools` array inside `isToolName`. Because that array was typed `ToolName[]`, the drift was asymmetric: adding a bogus name was a compile error, but *omitting* a real one was not, and an omitted name made `isToolName` return `false`, `resolveToolName` return `undefined`, and `ENABLED_TOOLS=that_tool` silently fail to enable a tool that exists, is registered, and dispatches correctly. Nothing failed and nothing was logged. The names are now a single frozen `TOOL_NAMES` tuple with `ToolName` derived from it, and `isToolName` tests membership of that tuple — the two surfaces are unable to disagree rather than merely tested for agreement. The compile-time direction was **demonstrated, not assumed**: deleting one name from the tuple now produces seven `TS2322` errors, at `TOOL_PRESETS.full`, `TOOL_PRESETS.all` and five `TOOL_ALIASES` entries, where the same omission previously compiled clean. A new unit test pins the two surfaces that cannot be collapsed — the `TOOL_DEFINITIONS` registry and the `CallToolRequest` dispatch — to that same list in both directions, checks that each registry entry's inner `name` field matches its key, and confirms every dispatch arm records analytics under its own name, which had been verified by hand once and never by machine. **The dispatch check is textual by design**: a `switch` has no runtime representation, so no test can enumerate its arms by importing anything; the check reads `src/index.ts` as text and **will fail if someone reformats a `case` label**. That trade-off is accepted deliberately and stated in the test file's header — a reformatted label is worth a failing test rather than a silent pass. Six mutations were shown red and restored to prove the guard is real, three of which compile cleanly and so are catchable by nothing else: a reformatted label, an arm for a tool that does not exist, and a registry entry whose advertised name disagrees with its key. **Nothing user-visible changes** — no tool, parameter, preset or alias moves, and `ENABLED_TOOLS` accepts exactly the names it accepted before. The new test is also the first in the repo to import `src/index.ts`, which builds the analytics singleton at module load; because that reads-or-writes an installation salt regardless of `ANALYTICS_ENABLED`, the test wrote `~/.weather-mcp/analytics-salt` on any machine without a local `.env` — it now hoists a fixed `ANALYTICS_SALT` and touches no home directory. (`src/config/tools.ts`, `src/index.ts`, `tests/unit/tool-name-parity.test.ts`)

## [1.25.14] - 2026-08-30

### Fixed

- **A release that published successfully no longer reports as a failed release.** `.github/workflows/publish.yml`'s `Verify publication` step polled `npm view` ten times at 15-second intervals — putting its last probe at ~138 seconds — and then emitted a bare `::error::` and exited 1. `npm publish` returns as soon as the registry accepts the tarball and says so itself, *"Your package is being processed and may take a few minutes to become available"*, so the step's 2.5-minute budget was never related to the delay it was waiting on by anything but luck. Measured across the ten releases v1.25.4 through v1.25.13, propagation took 0, 0, 75, 75, 76, 77, 96, 158, 189 and 250 seconds — a tight cluster near 76 s with a heavy tail, **bimodal rather than a rising trend**, which matters because a correct budget has to clear the tail rather than track a slope. Every lag above the last probe failed and every lag below it passed, across all ten, with no exceptions: the budget was the whole defect. Three published, signed, `latest` releases — v1.25.6, v1.25.11 and v1.25.12 — were displayed as failures on that basis, and the consequence is the reason it mattered: a red publish run reads as "not shipped" to anyone glancing at the Actions tab, and every corrective action it invites (a workflow re-run, a hand `npm publish`, a version bump to route around a version that already exists) is worse than the false alarm. **The poll now runs 40 attempts at 15 seconds**, putting the last probe at ~597 s — 2.4 times the worst lag observed, and wide enough that none of the ten measured releases would have reached it — and the trailing sleep after the final probe, which bought nothing, is skipped. **On exhaustion the step now emits a `::warning::` and exits 0** rather than asserting a failure it never measured: the poller cannot distinguish "npm is slow" from "npm dropped it", and if `Publish to npm` had itself failed the job is already red from that step, so the demotion is unconditional and can mask nothing. `continue-on-error: true` was rejected as the mechanism, because it would also swallow a genuine fault in the step's own script — a bad substitution, a missing binary — and report it as the same benign yellow; the point is to stop asserting failures that were not measured, not to stop measuring. The warning names the version, states that the tarball is signed and propagating, and prints the exact confirmation — the **registry URL**, not `npm view`, so the human's check does not go through a package manager's resolution policy — and the same text is written to the run summary, where a release engineer already looks, rather than only to an annotation that is easy to scroll past. The automated probe deliberately still uses `npm view`: across all seven green releases it saw the version within one poll interval of the registry's own recorded time, so there is no client-side cache lag to remove. **Release tooling only — nothing in the published package changed**; no tool, parameter, output or environment variable moves, and the step above it that decides whether to publish at all is untouched. Recorded as **G39** in `GOTCHAS.md`, whose duplicate **G55** is retired alongside it. Reported by **@dgahagan** ([#90](https://github.com/weather-mcp/weather-mcp/issues/90)). (`.github/workflows/publish.yml`, `docs/publishing/PUBLISHING.md`)

## [1.25.13] - 2026-08-30

### Fixed

- **`get_river_conditions` now renders flood-stage thresholds and historic
  crests for US gauges, which it has advertised since the NWPS integration
  and never once produced.** Three renderers read `gauge.flood` — the
  `### Flood Stages` block, `### Recent Historic Crests`, and the per-point
  flood label on the `detail="full"` forecast series — but the handler's only
  gauge source was the NWPS bounding-box list endpoint, which carries no
  `flood` object at all. The per-gauge detail endpoint that does carry one
  had a service method written for it that was **never called**. The
  thresholds are now fetched from that endpoint, merged into the existing
  per-gauge batch so the two calls overlap rather than doubling wall-clock,
  and cached for 24 hours as the near-static gauge metadata they are.
- **The types those renderers were written against described a shape NWPS
  has never returned**, so wiring the fetch alone would have replaced every
  US river report's gauge list with an error block rather than rendering
  anything. `flood.categories.<level>` is a `{ stage, flow }` object, not a
  bare number, and every field of a historic crest was misnamed — there is
  no `description` field upstream at all. Both types are corrected against
  captured live responses, which are now committed as fixtures so a future
  divergence fails a test instead of shipping.
- **A gauge publishing only some threshold levels renders only those**, with
  no row for the levels NOAA leaves unset, and a stage above the highest
  published level is still labelled against it rather than falling through to
  no label. NWPS marks an unpublished level with a large negative sentinel,
  which the previous code would have rendered literally.
- **A gauge publishing no thresholds at all now says so**, naming NOAA as the
  publisher, instead of silently omitting the section — so an absence of
  published thresholds is distinguishable from a lookup that failed. A failed
  or rate-limited lookup renders the gauge exactly as before: no threshold
  section, and NOAA's own `**Flood Category:**` line intact.
- **A historic crest with no recorded flow no longer prints one.** NWPS
  encodes an unrecorded crest flow as both a large negative sentinel and as
  zero; the previous truthy guard hid the zeros by accident and would have
  printed the sentinel. Read against a live capture, two thirds of one
  gauge's crest rows were affected, including a 28.55 ft flood.

## [1.25.12] - 2026-08-29

### Fixed

- **A forced `source: "noaa"` river query at Guam or the US Virgin Islands
  now renders the NWPS coverage disclosure instead of advice that cannot
  work.** `get_river_conditions` decided NWPS coverage from a country-code
  set alone (`{us, pr}`), but OpenStreetMap's `reverseCountry` lookup
  resolves every US territory to `us` at country zoom — the same code
  Puerto Rico gets — so the set matched and the tool advised expanding the
  search radius, even though NWPS has no gauges to find there at any
  radius. Guam and the US Virgin Islands (verified live at St Croix) now
  render the same "United States and Puerto Rico only" disclosure Toronto
  and Vancouver already got in v1.25.10, naming `source: "openmeteo"` as
  the global alternative.

  **Coverage now requires both signals**: the country set and the same
  `isInUS` bounding boxes the tool already used to route `source: "auto"`.
  The mainland is unaffected, San Juan still returns its 56 NWPS gauges,
  and Toronto/Vancouver's routing to NWPS is untouched, so they still
  reach the disclosure exactly as before. As a side effect, the Nominatim
  reverse-country lookup is now skipped entirely for a point outside every
  box, since the outcome there no longer depends on what country it
  resolves to — one fewer rate-limited request per forced-`noaa` query at
  a non-US point.

  Files: `src/handlers/riverConditionsHandler.ts`.
  ([#86](https://github.com/weather-mcp/weather-mcp/issues/86))

- **Puerto Rico's outlying coast and islands are recognized as US again.**
  Making the `isInUS` bounding boxes decide the river disclosure above
  promoted them from a routing hint to a rendered claim, and the Puerto
  Rico box covered only the island's populated middle. A forced
  `source: "noaa"` query at Punta Agujereada — the northwest tip, 18.5208 N,
  above the box's old 18.5 N edge — with a radius smaller than the nearest
  gauge answered *"NWPS gauges rivers in the United States and Puerto Rico
  only, and this location appears to be outside that coverage"*, at a point
  in Puerto Rico with 13 NWPS gauges inside 50 km and the nearest at 14 km.
  The box now spans the Commonwealth's real extent (17.85–18.55 N,
  −67.95 to −65.2 W), taking in that tip, Isla Caja de Muertos in the
  south, and Mona and Desecheo to the west.

  Because `isInUS` is shared, `source: "auto"` at those coordinates also
  reaches the US authority for current conditions, wildfire and climate
  normals. Forecasts follow only where the NWS grid cell is land: verified
  live, Mona Island (grid SJU 13,99) returns an NWS forecast, while the
  cells at the northwest tip and Isla Caja de Muertos are classified marine
  and answer *"Forecasts for marine areas are not yet supported by this
  API"*, so `get_forecast` there falls back to Open-Meteo with its usual
  note — the same data as before, correctly labelled. Alerts at Puerto Rico
  land already routed to NOAA by country code, not by the box; what the box
  adds for them is open water, so a point in the Mona Passage now gets NOAA
  marine alerts instead of no coverage. The east edge is unchanged, so
  St Croix and the British Virgin Islands stay outside and the territory
  disclosure above still renders there.

  Files: `src/utils/geography.ts`. Pinned by
  `tests/unit/geography.test.ts` (six box-edge cases) and
  `tests/unit/river-conditions-global.test.ts` (Punta Agujereada and Mona
  Island render the radius advice, not the disclosure).

## [1.25.11] - 2026-08-29

### Fixed

- **A weather value the model did not publish is now omitted, instead of being
  rendered as `0` or failing the call.** Open-Meteo answers HTTP 200 with JSON
  `null` for a sample past a model's horizon or outside its coverage, but the
  series types declared plain number arrays, so those nulls slipped past an
  `!== undefined` guard. Three user-visible consequences are fixed: a daily
  forecast missing its UV index threw and failed the whole `get_forecast` call;
  `get_current_conditions` rendered a fabricated zero in **Today's Range**; and
  a forecast day missing one of its High/Low pair dropped the entire
  temperature line rather than the one missing half. Each value now stands or
  falls on its own — a present value renders exactly as before, and an absent
  one is simply left out.

  **An ordinary forecast looks the same as it did.** Open-Meteo's default
  forecast publishes every sample, so nothing changes for a plain
  `get_forecast` request; the fix shows itself where nulls are actually
  published — a single model past its horizon under `compare_models` or
  `ensemble_spread`, and marine conditions at an inland or unmodelled point.

## [1.25.10] - 2026-08-28

### Fixed

- **An empty NOAA river result outside NWPS coverage now discloses the coverage
  gap instead of advising a wider search.** `get_river_conditions` with
  `source: "noaa"` at a non-US point rendered
  `ℹ️ **No river gauges found within 50 km**` followed by advice to expand the
  radius — advice that cannot succeed at any radius, under an ℹ️ that reads as an
  all-clear on a flood-safety tool. The coverage sentence existed but sat inside
  the handler's `catch`, and a non-US NWPS query does not throw, so it was
  unreachable in exactly the case it was written for.

  The report now states that NOAA's National Water Prediction Service gauges
  rivers in the United States and Puerto Rico only, that no gauges returned is an
  absence of coverage rather than an all-clear, and names `source: "openmeteo"`
  for global modeled discharge.

  **This also covers the default path,** which is the commoner way to reach it:
  `isInUS`'s CONUS bounding box contains Toronto and Vancouver, so those points
  route to NWPS on `source: "auto"` and got the same unusable advice — they now
  get the disclosure. **Routing itself is unchanged**; those points still route to
  NWPS, the tool simply says so. The coverage set is matched against the country
  the geocoder resolves, which is `us` for the United States and its territories.

  **Known limitation:** NWPS gauges neither Guam nor the US Virgin Islands, but
  OpenStreetMap resolves both to `us` at country zoom, so a forced
  `source: "noaa"` query there still renders the in-coverage advice rather than
  the disclosure — unchanged from before this fix, and tracked in
  ([#86](https://github.com/weather-mcp/weather-mcp/issues/86)).

  **A US point with no gauge in radius is untouched:** inside coverage, widening
  the radius genuinely can find a gauge, so that advice still renders
  byte-identically. Files: `src/handlers/riverConditionsHandler.ts`,
  `src/utils/locationResolver.ts`, `docs/TOOLS.md`.
  ([#85](https://github.com/weather-mcp/weather-mcp/issues/85))

## [1.25.9] - 2026-08-28

### Fixed

- **A lightning feed outage is now reported as unknown, not as a first-query cold
  start.** A transport failure to the Blitzortung feed was caught, logged and turned
  into an empty result, which was indistinguishable at the renderer from "this area
  has only just started being monitored". The report then asserted the benign cause —
  that a location's first lookup starts near zero coverage — and prescribed a remedy
  that cannot work during an outage: re-check shortly, when every re-check reads the
  same zero. An unreachable feed now renders
  `## ⚪ Safety Status: UNKNOWN (LIVE FEED UNAVAILABLE)` with an honest explanation
  naming the feed and its automatic background reconnect, and advises consulting
  official weather services instead of re-checking. A feed that drops partway through
  collection counts as an outage too, not only one that never connects. The same
  ⚪ heading renders inline in `get_weather_summary`'s `lightning` section rather
  than collapsing it. **Cold-start output is byte-identical** — a genuine first query
  for an area reads exactly as it always has. Files: `src/services/blitzortung.ts`,
  `src/handlers/lightningHandler.ts`, `src/types/lightning.ts`, `docs/TOOLS.md`,
  `docs/ERROR_HANDLING.md`.
  ([#76](https://github.com/weather-mcp/weather-mcp/issues/76))

- **Strikes already buffered from earlier monitoring now survive an outage instead of
  being discarded.** Every transport failure returned an empty strike list, so the
  server's own buffer went unread on the two outage shapes users hit most often — a
  feed that was already down when the query started, and one whose subscribe was
  refused. A strike 5 km away that arrived shortly before the feed dropped was
  reported as nothing observed. Buffered **ELEVATED**, **HIGH** and **EXTREME**
  strikes now retain their urgent verdict, with the full shelter recommendations and a
  caveat that the live feed could not be reached; buffered safe-band strikes remain
  listed, but the heading and message say current conditions are unknown rather than
  "no immediate lightning threat". The strikes returned during an outage are filtered
  by the query's own radius and time window, the same as on the healthy path.

- **A failed subscribe no longer leaves its geohashes recorded as subscribed.** They
  were written before the broker had accepted anything, so a second query for the same
  area — or the first query for a saved location whose startup pre-warm failed —
  skipped resubscribing, found a coverage stamp for a topic no one was listening to,
  and produced exactly the cold-start report this release exists to remove. The
  geohashes staged by a failed subscribe are now rolled back.

- **The lightning failure logs no longer carry broker detail.** The three stderr sites
  that record a feed failure passed the underlying error object through, and its
  message and stack name the broker host and port; they now record only the error's
  `name` and `code`. The failure reason has never appeared in the report itself, and
  still does not.

## [1.25.8] - 2026-08-27

### Fixed

- **A lightning strike whose distance is unknown is now reported as unavailable
  at every site that prints it, instead of being read as a strike at zero
  kilometres.** `LightningStrike.distance` is optional, but its only producer
  (`filterStrikes` in `src/services/blitzortung.ts`) always sets it — so four
  readers in `src/handlers/lightningHandler.ts` each invented their own handling
  of a state none of them could observe, and two of them were wrong in opposite
  directions. One such strike rendered `Nearest Strike: 0.0 km away` and
  `Distance: undefined km` simultaneously, beneath a green *no significant
  lightning activity detected* verdict. The `Nearest Strike` and
  `Average Distance` lines and the per-strike `Distance` rows now say
  `unavailable` when the distance is unknown, and print a figure only when there
  is a real reading. **`0.0 km` therefore means a strike directly overhead and
  nothing else** — the contract established for the safety assessment in
  v1.25.1, now honoured by every reader. The average distance is a mean over the
  strikes that carry a distance, rather than counting an unknown one as zero in
  the numerator while still dividing by it. `LightningStatistics.nearestDistance`
  and `averageDistance` are now `number | null` (`src/types/lightning.ts`).
  **No live feed produces this state:** it is a latent invariant held in
  `src/services/blitzortung.ts` with nothing enforcing it, reachable only through
  a future second producer, and it is now honoured rather than assumed.
  Reports with a distance on every strike are unchanged, byte for byte.
  ([#83](https://github.com/weather-mcp/weather-mcp/issues/83))

## [1.25.7] - 2026-08-27

### Fixed

- **Every non-safety category is now keyed on the number the report prints, so a
  figure and the label beside it can never disagree.** Twelve sites across
  `get_air_quality`, `get_current_conditions` and `get_forecast`'s
  `compare_models` computed a category from a raw upstream value while printing
  that value rounded. Sweeping the full grid of all twelve, **34 printed values
  mapped to two different labels before this change and none do after**
  (US AQI 5, European AQI 5, UV 4, Red Flag Threat 3, vapour-pressure deficit 3,
  topsoil moisture 3, model spread 2 in °F and 2 in °C, visibility 3 imperial and
  4 metric — every grid indexed by division). Touched
  `src/handlers/airQualityHandler.ts`, `src/handlers/currentConditionsHandler.ts`,
  `src/utils/fireWeather.ts`, `src/utils/modelComparison.ts` and
  `src/utils/unitFormat.ts`.

  **This is not a one-way change, and which way each surface moves is stated
  rather than smoothed over.** Measured over a `±1` window at each ladder
  threshold:

  - *Toward caution:* **UV** (399 of 16,004 sampled cases, none the other way),
    **Red Flag Threat**, and **vapour-pressure deficit** — all ascending `<`
    ladders, so rounding up at a seam raises the label.
  - *Away from caution:* **both AQI scales** (495 cases each, none the other
    way). The US AQI and the European EAQI are published as whole numbers, so
    banding on the integer is the correct reading of the scale rather than a
    softening — the code had been classifying at a precision the scale does not
    have. Also **topsoil moisture** and **imperial visibility**, by at most half
    a display unit (0.005 m³/m³, 0.05 mi), because both are
    descending-severity ladders; the alternative is two reports printing an
    identical number under different words.
  - **Visibility under metric preferences now keys on the km figure the report
    prints.** It previously keyed on a miles value the report never showed.
  - **A clear US report now reads `(clear)`.** NOAA publishes clear visibility
    as 16090 m, which prints `10.0 miles` but failed a `>= 10.0` test on the
    raw 9.99786 — so that branch could never fire, even at an exact ten statute
    miles. Three captured examples gain the suffix.
  - **The model-agreement spread bands on the whole degree it prints**, which in
    °C makes the ladder `tight ≤ 2`, `moderate 3–4`, `divergent ≥ 5`. That
    coarsening is inherent to printing a whole degree, not introduced here.
  - **Haines Index and Grassland Fire Danger values between rungs no longer read
    as the top rung.** Both ladders used strict equality on their middle rungs,
    so a value of `4.5` (or `2.5`) matched no arm and fell through to
    `Very High`. They are now contiguous; every integer keeps its label.

  **Ensemble-spread confidence is deliberately unchanged** — the IQR it bands on
  is never printed, so the rule has no referent there.

## [1.25.6] - 2026-08-27

### Fixed
- **A wave printing `0.5m` is no longer called `Calm (rippled)`, the band that ends below 0.5.** `get_marine_conditions` printed the significant wave height rounded to one decimal but decided the Douglas sea-state category from the raw, unrounded metres — so two reports could show the identical height under different sea states, and the label could contradict the number printed beside it. The sea state is now computed from the height the report actually prints. The two safety clauses had the same defect on both of their inputs: *choppy (short period)* and *long-period swell (powerful)* compared raw metres and raw seconds against their cutoffs while the report printed both at one decimal, so a swell displayed as `6.0s` could still trigger the clause that fires below 6 seconds. Both now key on the displayed period and the displayed height. **The sea-state change is one-way toward caution** — measured across `0..18 m` at `0.005 m` steps, **68 cases become more cautious and none become less cautious**, and the printed heights that previously mapped to two sea states each now map to one. **The two safety clauses move the other way, and that is the correct direction for them.** Their cutoffs are strict (`> 1.0 m`, `< 6 s`, `> 12 s`), so keying them on the displayed figures *removes* a qualifier wherever the raw value cleared a cutoff that the printed value does not — measured across height `0..3 m` at `0.005 m` steps and period `0..15 s` at `0.05 s` steps, **2,071 of 180,901 pairs lose a qualifier and none gain one**. A report whose own lines read `1.0m (3.3ft)` and `5.9s` was being called *choppy (short period)* by a test that reads "greater than 1.0 m", contradicting the number printed beside it; it no longer is. The sea state on the same report is unaffected. **Seven of the eight Douglas thresholds move; the eighth cannot.** Exactly seven printed heights were ambiguous — `0.5m`, `0.1m`, `2.5m`, `4.0m`, `6.0m`, `9.0m` and `14.0m` — because a one-decimal value can never land on `1.25 m`, so only the tenths-aligned thresholds were ever able to misfire — worth stating so nobody reads a seam test at 1.25 and concludes the fix did nothing. **Both marine render paths move together**: the NOAA gridpoint path used for the Great Lakes and major US coastal bays and the Open-Meteo path used for open ocean call the same band function, and both were driven against the built dist before and after. The wind-versus-swell dominance line is deliberately unchanged — it compares two raw values against each other, with no displayed threshold involved. Follows the same defect fixed in `get_lightning_activity` in v1.25.2 and `get_wildfire_info` in v1.25.5. (`src/utils/marine.ts`, `docs/TOOLS.md`)
- **A river forecast point printing at its action stage now carries the flood label.** `get_river_conditions` renders each forecast-series point's stage at two decimals at `detail="full"`, but derived that point's flood category from the raw, unrounded stage — so a stage of 7.996 ft against an action stage of 8 ft printed `8.00 ft` with **no flood label at all**. The number the reader sees had reached the threshold and the report did not say so. The category is now computed from the stage the report prints. **The gauge's published thresholds are deliberately left alone.** They are NOAA's own gauge metadata at NOAA's own precision; rounding them too would move the official action stage, which is not this project's to move — so a threshold of 8.004 ft still means 8.004 ft, and a stage displaying as `8.00` correctly stays below it. **One-way toward caution** — measured across `6..20 ft` at `0.0005 ft` steps against thresholds of 8 / 10 / 14 / 18 ft, **38 cases become more cautious and none become less cautious**. **US path only, and the other path is provably untouched**: this is the NOAA NWPS gauge path, and the Open-Meteo/GloFAS path used outside the US publishes no flood stages at all, so it never reaches this code — confirmed byte-identically against the branch base rather than by inspection, in both unit systems. Nothing about which gauges are found, their ordering, the observed stage, the trend line, or the historic crests changed. (`src/handlers/riverConditionsHandler.ts`, `docs/TOOLS.md`)

## [1.25.5] - 2026-08-27

### Fixed
- **A wildfire report whose nearest fire sits just past a tier threshold now returns the more cautious tier, on both of the tool's paths.** `get_wildfire_info` printed each fire's distance rounded to one decimal but decided the danger tier from the raw, unrounded measurement — so two reports could show the identical distance under different tiers. A fire at 5.02 km printed `5.0 km` and read 🟠 **HIGH ALERT**, while one at 4.98 km printed the same `5.0 km` and read ⚠️ **EXTREME DANGER**. The tier is now computed from the distance the report actually prints, so the displayed number and the tier it falls in can never disagree. **This surface needed the opposite endpoint rule from the lightning fix in v1.25.2, and the reason is worth stating**: lightning's bands improve as the distance grows, so rounding down toward the displayed figure can only move a report toward caution. Wildfire's bands invert — `<5 km` is the *most* dangerous tier — so rounding down moves a report toward danger being **under**-reported. The comparisons therefore became inclusive (`≤`) rather than staying exclusive, which also makes the sentence the report has always printed true: a fire at exactly 5.0 km is "within 5 km" in every ordinary reading, and it now reads **EXTREME DANGER** instead of HIGH ALERT. **The change is one-way toward caution** — measured across `0..65 km` at `0.005 km` steps against the shipped rounding helper, **32 cases become more cautious and none become less cautious**, and the three printed distances that previously mapped to two tiers each (`5.0`, `25.0`, `50.0` km) now map to one. The affected windows are narrow — `[5, 5.05]`, `[25, 25.05)` and `[50, 50.05]` km, the middle one half-open because `toFixed` rounds `25.05` up while `5.05` and `50.05` round down — so a report outside them is byte-for-byte what it was, confirmed by driving the built dist against four live points in both unit systems before and after. **Both routing paths move together**: the NIFC named-incident path used in the US and the NASA FIRMS satellite-detection path used everywhere else are separate code with separate wording, and both are fixed, both are covered by the new tests, and both were driven live. **One deliberate exception, in the other direction.** The fire that drives the assessment is the nearest one that is not fully contained, and that test also ran on the raw value while the report printed containment rounded to a whole percent — so a fire at 99.6% displayed `**Containment:** 100%` and still produced **EXTREME DANGER**, which is exactly the incoherence the uncontained-fire filter was introduced to remove, surviving at the rounding edge. The filter now keys on the displayed containment, so a fire shown as `100%` no longer drives the tier. This is marginally *less* cautious and is taken deliberately: a report can no longer show `100%` contained beside an evacuation warning, and the exclusion note the report already printed — *"is 100% contained and excluded from the danger assessment"* — is now true at the rounding edge rather than false. A fire at 99.4% still displays `99%` and still produces **EXTREME DANGER**. Separately, the published tier table in `docs/TOOLS.md` had the same seam the lightning table did: it listed `EXTREME DANGER (<5km)` and `HIGH ALERT (5-25km)`, so 5 km appeared in one row's range and was excluded from the other's, and a reader classifying a report by its own printed number could reach a different tier than the server did. The table now states endpoints that admit one reading — **EXTREME DANGER** ≤5 km, **HIGH ALERT** >5–25 km, **CAUTION** >25–50 km, **AWARENESS** >50 km — says that the tier keys on the distance as displayed, and notes the containment exclusion. Follows the same defect found in `get_lightning_activity` ([#80](https://github.com/weather-mcp/weather-mcp/issues/80), fixed in v1.25.2). (`src/handlers/wildfireHandler.ts`, `docs/TOOLS.md`)

## [1.25.4] - 2026-08-26

### Fixed
- **The release script no longer corrupts `CHANGELOG.md` when a release note contains a `$`.** `scripts/update-docs-for-release.sh` promotes the `[Unreleased]` section into the new version section with `String.replace(pattern, string)`, and JavaScript interprets `$` sequences inside a replacement **string** — `` $` `` means *everything in the file before the match*, `$'` means everything after it, and `$&` and `$1`-`$9` have their own meanings. The notes for this very release contain the phrase *the numeric form matches `^[0-3]$` rather than going through `parseInt`*, where the `$` is followed by a backtick, so preparing v1.25.4 spliced the file's own seven-line header into the middle of that sentence and pushed the rest of the bullet below a second copy of the preamble. **Nothing threw and nothing caught it**: the write succeeded and `scripts/check-doc-versions.sh` reported all checks passing over the corrupted file, because it verifies version strings, tool counts and the link-reference block — none of which the splice touches. The replacement is now a **function**, which inserts the string literally and has no metacharacters at all, so the fix removes the hazard rather than escaping this one instance of it. The sibling `sed` half of the same trap was already guarded (`SUMMARY_SED` escapes `/`, `&` and `\` in the one-line summary); only the JavaScript half was missed, because a template literal passed to `replace` looks like plain interpolation. The two other `replace` calls in the script are unaffected — both use `$1` deliberately and substitute URLs and version strings, which cannot contain a `$`. **Release tooling only — nothing in the published package changed**, and no previously released changelog section was affected: this is the first release note in the project's history to quote a regular expression. Recorded as **G35** in `GOTCHAS.md`. (`scripts/update-docs-for-release.sh`)
- **Numeric `LOG_LEVEL` values now take effect, and the documented default was the loudest setting there is.** `LogLevel` is a numeric TypeScript enum, so it carries reverse mappings: the guard `levelStr in LogLevel` was true for `"3"`, and the lookup then returned the *string* `"ERROR"` rather than the number `3`. The level gate compares a number against that string, which coerces to `NaN`, so the comparison was never true and **nothing was ever suppressed**. The issue reported this as the documented interface silently doing nothing; it was worse than nothing. Every value from `0` to `3` ran the server at full `DEBUG` verbosity, so `LOG_LEVEL=1` — the value `README.md`'s MCP client config block tells you to copy, the value `.env.example` ships, and the value both files document as the default — made the server **noisier** than leaving the variable unset, which correctly ran at `INFO`. Only the four *names* worked, and only by accident of the same lookup. **Both spellings are now accepted and neither is deprecated**: `0`/`1`/`2`/`3` and `DEBUG`/`INFO`/`WARN`/`ERROR`, case- and whitespace-insensitively, so every existing MCP client config carrying `"LOG_LEVEL": "1"` becomes *correct* rather than starting to warn. The parse no longer indexes the enum by a runtime string at all — it matches an explicit ordered name list and derives the level from its index, which removes the hazard from the file rather than guarding it, so the next person tidying that function cannot reintroduce the bug. **An unusable value is now heard rather than silently accepted.** `4`, `-1`, `1.9`, `3wat`, `TRACE`, an empty string and a stray leading space all previously reached `INFO` with no diagnostic; each now emits one `Invalid LOG_LEVEL: "…". Expected 0-3 or DEBUG/INFO/WARN/ERROR. Using default: INFO` line on stderr, echoing the value **as supplied** so an invisible whitespace typo is visible inside the quotes — an empty string renders as `""` and a stray leading space is legible between them. The echo is **escaped and bounded** rather than interpolated raw: it goes through `JSON.stringify` and is capped at 64 characters, with the true length reported when it is cut. Every log record this server writes to stderr is a single JSON object, and this warning is the only line on that stream whose content comes from an environment variable — the one other unstructured line, the `[ToolConfig] Enabled tools` startup notice, echoes only tool names from a fixed set — so an embedded newline in the variable would otherwise let a mistyped `LOG_LEVEL` forge a log entry for anything reading that stream by line, and a pasted file would become the entire diagnostic. Escaping preserves the visible-whitespace property the diagnostic exists for, and ordinary typos are unaffected: the warning for `4` is byte-identical either way. It falls back to `INFO` and deliberately **does not clamp** the way the cache config does: clamping `4` to `ERROR` would let a typo *silence* the server, a misconfiguration that hides its own diagnosis, so the fallback fails toward being heard. For the same reason the numeric form matches `^[0-3]$` rather than going through `parseInt`, which would take `1.9` as `1` and `3wat` as `3` — the domain has four members, exactness is free, and a typo should be told rather than rounded. An **absent** variable stays silent, since not configuring a thing is not a misconfiguration. The warning goes through `console.warn` rather than the logger, for two binding reasons: the logger singleton is mid-construction when the parse runs, and `console.warn` writes to stderr, the only stream an MCP server may use. **The startup line no longer reports a value that is not in force.** It echoed the raw environment string, which was harmless while the raw string meant nothing; with the parse working it would have become a diagnostic that lies, reporting `"logLevel":"4"` for a server actually running at `INFO`. It now reports the effective level. Verified against the built dist across the full input domain — seventeen values swept, each emitting one line at all four levels and read for which survived — and by four spawns of the server from a directory outside the repo, since this repository's own `.env` sets `LOG_LEVEL=0` and a probe from the repo root would silently test that instead of a default install. **Nothing about what is logged, or at which level any existing call site logs, has changed** — only which levels are emitted. stdout stayed empty throughout, on every probe. Reported by **@dgahagan** ([#78](https://github.com/weather-mcp/weather-mcp/issues/78)). (`src/utils/logger.ts`, `src/index.ts`)
- **The `get_lightning_activity` parameter reference no longer publishes a `timeWindow` range the server rejects.** `docs/TOOLS.md` documented `timeWindow` as accepting `1-180` minutes while the handler validates `5-120`, so a caller following the reference with `timeWindow: 1` or `timeWindow: 180` got a validation error for a value the reference called legal. The documented range is now the range the server enforces. **Documentation only — no behaviour changed**, and the fix brings the docs up to the code rather than the reverse: the validator, its own error message (*"timeWindow must be a number between 5 and 120 minutes"*) and the published tool schema in `src/index.ts` already agreed on `5-120`, and the documented default of `60` was correct throughout. (`docs/TOOLS.md`)

## [1.25.3] - 2026-08-26

### Fixed
- **The geometry disclosure on a national CAP alert list no longer contradicts the line directly beneath it, or changes with `detail`.** When `get_alerts` lists warnings from the national CAP feeds of India, the Philippines or Indonesia, alerts whose area geometry could not be loaded are listed in a country-level block above a disclosure naming how many they are. That count was computed over the **display-capped slice** rather than over the block it describes, which was wrong twice over. It contradicted the remainder line about twenty lines below — the `standard` read said `Area geometry for 10 alerts could not be loaded or parsed` directly above `…and 40 more warnings` — and it **changed with `detail`**, which is incoherent for a fact about an upstream feed: the feed does not know what verbosity the caller asked for, so the same India read reported `10` at `standard` and `25` at `full` for one unchanging set of alerts. The count is now computed over the whole country-level block, so it is invariant under `detail` and describes the block rather than the page. **Both sentences that report it now read one binding**, so the block-scoped disclosure and its sibling line (the one that fires when the matched warnings consume the entire display cap) are structurally unable to diverge. **The sentence carrying the count was reworded to match its own scope:** where it said the alerts are *listed at country level*, it now says they are *treated as country-level* — when the display cap pushes some of them into the remainder they are routed country-level without appearing anywhere on the page, and the claim has always been about which way the alert was routed, never about where it was printed. **The behaviour change, and it discloses more rather than less:** the disclosure is gated on that count, so the case where only the *remainder* lost geometry — every shown warning has usable geometry, the ones past the cap do not — previously printed nothing at all and now renders. **No warning's visibility, matching, ordering or capping moved.** Every alert that was listed is still listed, in the same block, in the same order; the polygon-matching split is untouched, and an incomplete ring set still may include a point and may never exclude one. `get_weather_summary`'s `alerts` section renders through the same handler and moves with it — at its default `detail` it shows the country-level counts block, whose total the corrected disclosure now agrees with, and driven at `detail="standard"` it carries the corrected disclosure itself. Verified against the built dist on the live SACHET feed: the `standard` and `full` reads disclose the same number as each other, equal to the `summary` block's country-level total and to shown + remainder in each read, on both public paths. (`src/handlers/alertsHandler.ts`)
- **The keyless "not yet covered" message no longer claims India's alerts are matched to your exact point.** Asked for alerts somewhere outside coverage with no `GOOGLE_WEATHER_API_KEY` configured, `get_alerts` lists where it *can* answer, and that sentence attributed polygon matching to all three national CAP countries at once — *"via their national CAP feeds, matched by alert polygon — India (NDMA SACHET), the Philippines (PAGASA), and Indonesia (BMKG)"*. India has never been point-matched: SACHET serves geometry from a separate endpoint that returns HTTP 403 to server-side clients, so Indian warnings render in the country-level block with an explicit note, exactly as v1.24.0 designed and documented. The sentence now splits the precision claim — the Philippines and Indonesia matched by alert polygon, India matched at country level — while still naming all three countries, since they are the coverage answer and under-claiming a real capability would be its own error. The module's own header docblock made the same false claim and is corrected with it. Nothing else about the message changes, and it still never names Google. This brings the code up to the docs rather than the reverse: `docs/TOOLS.md`, `README.md`, `CLAUDE.md` and the `get_alerts` tool description already stated India's country-level precision correctly. (`src/handlers/alertsHandler.ts`)

## [1.25.2] - 2026-08-26

### Fixed
- **A lightning report whose nearest strike sits just past a threshold now returns the more cautious band.** `get_lightning_activity` printed the nearest-strike distance rounded to one decimal but decided the safety verdict from the raw, unrounded measurement — so two reports could show the identical distance under different verdicts. A strike at 50.02 km printed `50.0 km` and read 🟢 SAFE, while one at 49.99 km printed the same `50.0 km` and read 🟡 ELEVATED. The verdict is now computed from the distance the report actually prints, so the displayed number and the band it falls in can never disagree. **The change is one-way toward caution**: rounding down to the displayed figure can only lower a distance, which can only raise severity — measured across `0..60 km` at `0.001 km` steps, 148 cases become more cautious and **none** become less cautious. The affected windows are narrow: `(50, 50.05]`, `(16, 16.04995]` and `(8, 8.04995]`, so a report outside them is byte-for-byte what it was. **Both surfaces move together** — `get_weather_summary`'s `lightning` section runs through the same handler, and since `get_lightning_activity` is not in the default `basic` preset while `get_weather_summary` is, the summary is the path a default install actually has to this verdict. Separately, the published band table in `docs/TOOLS.md` was itself wrong: it read `Elevated (16-50km)` where the code bands 16.0 km as **high**, and listed 8.0 km inside `High (8-16km)` while `Extreme (<8km)` excluded it, so a reader classifying a report by its own printed number could reach a different verdict than the server did, for two independent reasons. The table now states endpoints that match the code and admit one reading — **Extreme** ≤8 km, **High** >8–16 km, **Elevated** >16–50 km, **Safe** >50 km — and says that the band keys on the distance as displayed. Reported by **@dgahagan** ([#80](https://github.com/weather-mcp/weather-mcp/issues/80)). (`src/handlers/lightningHandler.ts`, `src/utils/displayBanding.ts`, `docs/TOOLS.md`)

## [1.25.1] - 2026-08-25

### Fixed
- **The lightning report no longer claims no strikes were observed while listing strikes.** `get_lightning_activity`'s 🟢 SAFE verdict means *the nearest strike is beyond 50 km* — it never meant *nothing was found* — but the report said the latter, printing `No lightning strikes observed during the limited monitoring period` or `No significant lightning activity detected in the area` directly above `Total Strikes: 20`, `Active Thunderstorm: Yes`, and a list of the strikes themselves. Both coverage states were affected: the reported partial-coverage case and an adjacent complete-coverage one that nobody had filed. A `safe` verdict with strikes present now states the fact and claims only what the band actually means — `Nearest lightning 203.2 km away — no immediate lightning threat at this location.` — which is the semantics `docs/TOOLS.md` already published for the band. **With no strikes found, every word is unchanged**, on both coverage paths. The limited-coverage ⚠️ caveat gained a matching variant: an absence of strikes is not what is under-informed when strikes were found, so with strikes present it now says what is — *the nearest-strike distance below is a floor, because a closer strike could have occurred during the minutes that were not monitored* — which is exactly the number the verdict rests on. The coverage recommendation is unchanged and still fires whether or not strikes were seen, and it deliberately stays inside the `safe` gate, so nothing tells a caller with lightning inside 8 km to "treat this result as inconclusive". Both surfaces are fixed at once: `get_weather_summary`'s `lightning` section runs through the same handler, and since `get_lightning_activity` is not in the default `basic` preset while `get_weather_summary` is, the summary is the path a default install actually had to this text. Separately, a strike at exactly `0.0` km — coordinates equal to the query point — was read with `||` rather than `??`, so it fell through as "no strikes" and rendered a green all-clear for a strike on top of the caller; it now bands `extreme`. Internally, the safety sentence and the coverage caveat are now driven by the same value the verdict itself was banded on, so the two can never describe the same report differently. Reported by **@dgahagan** ([#77](https://github.com/weather-mcp/weather-mcp/issues/77)). (`src/handlers/lightningHandler.ts`)

## [1.25.0] - 2026-08-25

### Changed
- **`mqtt` is now an optional dependency, so you can install without it.** Nothing changes for anyone who does nothing: optional dependencies are installed by default, so a plain `npm install` or `npx` still gets `mqtt` and lightning works exactly as before. What is new is that you can now decline it — `npm install -g @dangahagan/weather-mcp --omit=optional` installs **121 packages instead of 163**, dropping 42. `mqtt` is the only dependency in the tree that serves a single tool, and that tool (`get_lightning_activity`) is not in the default `basic` preset, so until now every install carried it for a feature most installs never expose. **What you give up, on both surfaces it reaches:** `get_lightning_activity` returns an error naming the package and how to get it back, and `get_weather_summary`'s optional `lightning` section renders as `## lightning (unavailable)` carrying the same message — the summary itself still succeeds and its other sections are unaffected. Neither ever reports "no strikes": a missing package rendering as an all-clear on lightning is exactly the fabricated-safe-answer this project treats as its worst failure mode, so the absence is a contract failure that propagates, not a silent degradation. The same holds for a package that is present but **unloadable** — a damaged or partial install — which reports its own distinct message and remedy rather than borrowing the "reinstall without --omit=optional" advice, since that install never omitted anything. The server does not cache that state, though Node caches the failed module itself, so a repaired install needs a restart to take effect. **The opt-out applies to the published package, not to a source build** — `import type` erases from the emitted JavaScript, but TypeScript still needs `mqtt`'s bundled declarations to compile, so building from a clone continues to use a plain `npm install`. Internally the package is no longer imported at load time at all: it is resolved by a memoised dynamic `import()` at its single call site, behind a single-flight promise so that concurrent callers share one resolution and one log line. That was not merely an optimisation — the service module is imported unconditionally at startup, above the tool gate, so before this change a missing `mqtt` did not disable one tool, it prevented the server from starting at all and `tools/list` never answered. Verified against the built dist with the package absent: the server starts, non-lightning tools return normal results, the two lightning surfaces report unavailable, startup logs the reason exactly once regardless of how many saved locations are pre-warmed, and with the default `basic` preset nothing about `mqtt` is logged at all. (`src/services/blitzortung.ts`, `src/errors/ApiError.ts`, `package.json`)

### Fixed
- **Version headings in this changelog now link to their diff.** Each `## [X.Y.Z]` heading is a reference-style Markdown link, which renders as a link only when a matching definition exists at the foot of the file. The release script added the heading without the definition, so every new version showed up as literal `[X.Y.Z]` bracket text with no way to click through to what changed. New releases now get that definition automatically, and `[Unreleased]` is re-pointed to compare against the version just released. A few older versions were never tagged, so they have nothing to compare against and deliberately stay plain text — a link naming a tag that does not exist would only 404.

## [1.24.0] - 2026-08-24

### Added
- **Keyless national CAP alerts for India, the Philippines, and Indonesia on `get_alerts`** - `get_alerts` answered keyless for the US, Canada and 38 European countries, and since v1.23.0 for ~45 more territories **only with a billed Google key**. Everywhere else got a shrug — including India (1.4 B people), Indonesia (280 M) and the Philippines (115 M), and for India there was no path at all, because Google's own coverage 404s there (v1.23.0 live verification). All three countries publish official, keyless **CAP 1.2** feeds *with polygon geometry* — a strictly better source class than anything the server has for Europe, whose keyless feeds carry no geometry at all. The ICR framed these as three independent efforts, one service each; they are in fact the **same shape** (an RSS/Atom index listing per-alert CAP documents), so this ships as **one shared CAP ingestion layer plus three data-only feed adapters**, not three services. The new branch sits between the offshore `isInUS` fallback and the Google branch, so the routing invariant holds by construction: reaching Google still proves the point is in no keyless authority, and **none of these three ever contacts Google, key or no key**. **Matching is by the alert's own polygon** where the publisher supplies geometry inline — the Philippines and Indonesia today — which is the first keyless point-level alert matching in this server; a warning is shown only when its ring actually contains the requested point, verified live against BMKG, whose single active warning correctly read as *"1 active warning elsewhere in Indonesia, none covering this point"* for Jakarta. **India is country-level in practice**: SACHET publishes geometry from a separate `FetchPolygonXMLFile` endpoint that returns HTTP 403 to server-side clients while the CAP document endpoint on the same host returns 200 to a bare `curl` — endpoint-specific WAF blocking, not fingerprinting, confirmed across headers and alert ids — so 44 of 45 polygon fetches fail per refresh and those warnings render in the country-level block with an explicit "geometry could not be loaded or parsed" note. That is the designed degradation, and the important half is what it is **not**: an alert whose geometry is missing is always listed, never dropped, because treating "geometry unavailable" as "not near you" would be a fabricated all-clear on safety data. The docs say per-country which precision applies rather than claiming polygon matching uniformly. **Contract, not garnish, throughout**: an index failure propagates with a fixed sanitized message; a right-root document with no usable envelope (`<rss><error>maintenance</error></rss>`) throws rather than reporting zero alerts; when some documents fail the count is disclosed and stated to be *not* an all-clear for those alerts; and a ✅ is reserved for a feed that was read **in full** — when nothing loads the output renders `ℹ️`, and when only *some* alerts could not be read the honest-empty answer says so rather than printing a green check the feed never supported. Read-time filtering drops non-`Actual`, `Cancel`, expired and superseded warnings, and `responseType: AllClear` **last** — PAGASA's "Final" advisory is itself an `Update` carrying `AllClear` *and* the `references` that retire the prior advisory, so dropping AllClear earlier would leave a cancelled but unexpired advisory live. Caching keys documents and polygons on **`(identifier, published stamp)`, not identifier alone**: a SACHET RSS `guid` is the alert *thread* id and its URL serves whatever the latest version is, so identifier-only keying would keep serving the version first seen — an alert extended from 12:00 to 15:00 would read as *no alert* after 12:00. The pair is encoded as one injective token because `Cache.generateKey` joins with an unescaped `:` and both parts routinely contain colons. The country list caches the complete **unfiltered** set and filters on every read, so an original reappears when the Update superseding it expires first; geometry state never enters the 24 h document cache, so a transient polygon failure cannot freeze an alert to country-level for a day; and `polygonUnavailableCount` is derived over the returned view rather than cached, so the disclosure line can never name a count that contradicts the block beneath it. **Security surface**, this being the first feature to fetch URLs supplied by an upstream body: each feed carries a required HTTPS host/path allowlist checked before every document and geometry fetch, with userinfo and explicit ports rejected; redirects are not followed, so a 3xx cannot walk a request off an allowlisted host; response size is capped at the transport as well as after reading; a refused URL is counted, logged as a security event, and never fetched; and no log line or error message ever carries a URL, a response body, or alert geometry. Bounds throughout — 200 index items, 256 rings per warning, 10,000 points per ring, a 6-way fan-out, a per-feed request-start limiter honouring BMKG's documented 60 req/min, and a 40 s refresh deadline that starts no new work, aborts in flight sockets, and counts anything unsettled as unavailable. An **incomplete** ring set may include a point but never exclude one — whether the 256-ring cap discarded it or an individual `<polygon>` sibling failed to parse, the surviving rings can still put a warning in the matched block, while a warning they miss falls to the country-level block with the geometry disclosure instead of disappearing. Only geometry that parsed in full is allowed to answer "this does not cover you"; a point covered solely by a dropped ring must never read as "elsewhere". **First XML dependency**: `fast-xml-parser@^5.11.0` (the 4.x line fails `npm audit --audit-level=moderate`). Its parser is lenient — `'<a><b></a>'` parses without throwing — so well-formedness goes through `XMLValidator` first, a `<!DOCTYPE` declaration is refused outright, an HTML error page served with HTTP 200 is reported as a shape failure rather than zero alerts, and because `XMLValidator` itself accepts two self-closing roots (including two sharing a tag name, which the parser silently coalesces into an array) the root check is a post-parse structural one. **Byte-identity verified**: built-dist `get_alerts` output for Kansas City (NOAA), Toronto (GeoMet), Berlin (MeteoAlarm) and **Sydney with a key** is identical to the branch base, md5 for md5, with the keyed pair run by propagating one key explicitly into both child processes and asserting the Google attribution in both before comparing; keyless Sydney differs by exactly the one coverage sentence. Ten existing test files pass **unedited** — the new service parameters are optional and trailing, so every existing caller stays on the old path by construction. **Live-verified** across six points in both `standard` and `full` and through `get_weather_summary`: SACHET cold refresh 8.0 s against the 40 s deadline, warm refresh 26 ms re-fetching the index only, zero disallowed URLs on any feed, attributions byte-exact, no `Unknown | Unknown | Unknown` line, and the geometry disclosure count matching its block exactly (25 shown + 20 remainder = 45 failures). Reading that output caught a defect no assertion did: *"No active weather alerts for your location in Philippines"*, now given its definite article. Deliberately out of scope: Mexico (CONAGUA — no reachable feed index), Japan (JMA — area-code JSON, not CAP), SACHET's undocumented `FetchLocationWiseAlerts` POST shortcut, ETag conditional GETs, `language`/`source` parameters, `active_only: false` history, `check_service_status` rows, sub-country matching for Europe, and any behavioural change to the NOAA / GeoMet / MeteoAlarm / Google paths. (`src/services/nationalCap.ts`, `src/utils/capParse.ts`, `src/utils/pointInPolygon.ts`, `src/types/cap.ts`, `src/handlers/alertsHandler.ts`, `src/handlers/weatherSummaryHandler.ts`, `src/config/cache.ts`, `src/index.ts`)

- **Heat/cold stress context on `get_current_conditions` (WBGT + frostbite time-to-onset)** - The tool already showed *how it feels* — `Feels Like (Heat Index)` / `(Wind Chill)` in the US, apparent temperature elsewhere — but never what that means for the body. A wind chill of −40 °F and one of −5 °F rendered identically in form, yet one freezes exposed skin in minutes. Two gated lines now close that gap on **both** the NOAA and Open-Meteo paths (and therefore in `get_weather_summary`'s current section, which renders through the same formatters): a 🥶 **frostbite risk** line banding a computed North American Wind Chill Index into a time-to-onset for exposed skin, and a 🥵 **heat stress** line banding an estimated WBGT into exertion-risk categories, since heat index alone understates humid-heat risk for outdoor exertion. This is the Fosberg pattern (v1.20.0) in its purest form — a pure computation module, disclosed heuristic bands, honest derived-not-official framing — except with **zero service changes, zero new request variables, and zero cache-key changes**: every input was already fetched on every path, so the whole feature is one new pure util module, handler rendering, two config gates, and docs. **There is no new parameter and no schema change** (design principle 1: automatic output enhancement over parameter proliferation). Lines render only when thresholds are crossed — effective wind chill at or below −18 °F, or air temperature at or above 80 °F *and* rounded WBGT at or above 80 °F — so moderate-weather output is **byte-identical**, verified by diffing built-dist output for a moderate US point (San Francisco, NOAA path) and a moderate non-US point (Milan, Open-Meteo path) in **both imperial and metric**, plus the METAR source, against the v1.23.0 branch base: identical md5 across all five probes. The existing unit fixtures all sit at moderate temperatures, so every one of them passes unedited — that *is* the lock. **Which number drives the band is the load-bearing decision**: on the NOAA path a station-published `windChill` drives both the band and the display, so the risk statement can never disagree with the `Feels Like (Wind Chill)` number above it; absent one, the index is computed from temperature and sustained wind. On the Open-Meteo path it is always computed and **never banded off `apparent_temperature`**, which is a Steadman model making a different claim — and because the `Feels Like` line therefore does *not* show the band's basis, that line echoes its own value (live at Vostok: `Feels Like` −86 °F while the actual wind chill driving the band is −113 °F, a 27° gap that would have been invisible). Both bands are computed from the **rounded** display value, so the shown number and its band can never disagree at an edge (the v1.20.0 fire-weather lesson). A **calm-air carve-out** keeps the warning alive below the formula's 3 mph validity floor — −50 °F air freezes skin regardless of wind — by substituting the air temperature as the effective value; the pure helper still returns `null` there, staying faithful to the published domain, and the substituted value is named **"air temperature … in calm air"** rather than dressed up as a wind chill it is not. Wind that was **never reported** is kept distinct from measured calm air — a station with a dead anemometer would otherwise have its −25 °F observation rendered as "in calm air", asserting a fact nobody measured while the air-temperature band quietly understated a blizzard; that case now says wind is unknown and that skin could freeze sooner. Both numbers are disclosed as **computed by this server**, and the heat line carries a mandatory in-output caveat naming the two ways it can mislead: *estimated from temperature and humidity assuming full sun; thresholds vary with acclimatization*. That full-sun assumption is the ABM model's own published bias and it is visible in practice — Phoenix at 109 °F and 15 % RH still scores WBGT 92 "Extreme". Missing inputs omit the line silently with no `⚠️` note (garnish, not contract), and NaN never reaches the output. **Live-verified**: Vostok renders Extreme frostbite risk at a −113 °F wind chill matching the design's recorded upstream probe; New Orleans (NOAA) and Kuwait City (Open-Meteo) render the WBGT line with its caveat; metric and imperial produce identical bands with values in the caller's unit (−113 °F ↔ −81 °C, 95 °F ↔ 35 °C). Deliberately out of scope: the METAR path (one render path per release, the standing Fosberg-on-METAR precedent), forecast-path per-day thermal stress, and the full Liljegren WBGT, which needs solar radiation and an iterative solve. (`src/utils/thermalStress.ts`, `src/handlers/currentConditionsHandler.ts`, `src/config/displayThresholds.ts`, `src/utils/units.ts`, `src/index.ts`)

### Changed
- **Alert coverage statements now name India, the Philippines, and Indonesia.** The keyless `get_alerts` not-covered message and the tool description list the three new countries, and every "outside/beyond the US, Canada, and Europe" boundary sentence across the README, `docs/TOOLS.md`, `docs/GOOGLE_WEATHER_KEY_SETUP.md`, `SECURITY.md` and `CLAUDE.md` moves with them. The not-covered sentence is the only existing rendered string this release changes, and it is reached only on the keyless elsewhere path. Also corrected in `docs/TOOLS.md` and the Google key guide: the claim that Google returns the same answer for "no active alerts" and "region not covered" — falsified during v1.23.0 live verification, which is why an uncovered region already renders a distinct no-coverage note rather than a ✅.

### Fixed
- **The "…and N more" line on a capped alert list no longer tells you to raise a detail level you are already at.** When `get_alerts` caps a long list it appends a remainder line — `*…and 16 more warnings, mostly Moderate. Use detail="full" to see more.*` — and that closing hint rendered even when the call was already `detail="full"`, where `FULL_DISPLAY_CAP` is the last cap there is and no parameter reaches the rest. On the India path this was routine rather than theoretical: a live read on 2026-08-24 showed 39 active NDMA SACHET warnings, 25 rendered and 14 described only by a sentence pointing at a door that does not exist. The hint is now gated on the detail level, so below `full` it reads exactly as before — the advice is correct and actionable there, since the cap really does rise from 10 to 25 — and at `full` the line simply ends after the count and severity mix. Applies to all four renderers that cap: MeteoAlarm (Europe), the national CAP feeds (India, the Philippines, Indonesia), the keyed Google fallback, and MSC GeoMet (Canada). Output at `summary` and `standard` is byte-identical to v1.23.0.

### Documentation
- **The README now names the official package and shows how to verify it.** Republished copies of this server exist on npm under other scopes; they are MIT-licensed forks, which the licence permits, but they are not maintained here and are usually several versions behind. The README states plainly that the official package is `@dangahagan/weather-mcp`, published from this repository via npm trusted publishing, and gives the one command that checks a tarball's provenance attestation against the exact commit and workflow that built it (`npm view @dangahagan/weather-mcp@latest dist.attestations`) — so you can confirm what you are installing without installing it first. The issue tracker covers the official package only; anything installed from another scope should be reported to that package's publisher.

## [1.23.0] - 2026-08-18

### Added
- **Global alerts fallback on `get_alerts` (optional `GOOGLE_WEATHER_API_KEY`)** - `get_alerts` routes by country — US → NOAA, Canada → ECCC via MSC GeoMet, 38 European countries → MeteoAlarm — and everywhere else returned a polite "not yet available for this region". That elsewhere branch was the largest remaining hole in the server's safety-data story: an Australian, Japanese, or Brazilian user asking "any weather warnings?" got a shrug, and alerts are the highest-value category in the routing doctrine. WMO's Severe Weather Information Centre, the keyless candidate for exactly this hole, was verified not production-usable during v1.19.0 and nothing has changed. An optional key now fills the gap with Google's Weather API `publicAlerts:lookup` endpoint, an aggregation of official national feeds across roughly 45 territories including Australia, New Zealand, Japan, South Korea, Taiwan, the Philippines, Thailand, Singapore, Vietnam, Brazil, Mexico, Ecuador, Jamaica and Côte d'Ivoire. **The keyless authorities are untouched and never contact Google** — NOAA, ECCC, and MeteoAlarm are jurisdictional authorities and stay first choice even when a key exists, and the branch order alone guarantees it: reaching the Google branch already proves the point is none of those. **No client-side country allowlist ships in code**: Google's own caveat is that alert regions are provider polygons and "country and region coverage alignment may not be exact", so a hardcoded list would drift and mis-gate border regions — Google answers the coverage question per request instead, and an uncovered answer is cached so the region isn't re-probed. **Unlike the pollen key, this data is contract, not garnish.** Pollen is a section riding an air-quality response; alerts *are* the tool's entire answer, so the failure posture is the peer-source posture of the GeoMet and MeteoAlarm services: a rejected key, quota exhaustion, timeout, or network failure propagates with a fixed sanitized message rather than degrading silently, because a fabricated "✅ no alerts" produced by a failed fetch would be a dangerous lie about safety data. **An empty answer is split into its two real causes**, because they mean opposite things: a covered region with nothing active (HTTP 200) renders "no alerts found" with a standing coverage caveat rather than a bare all-clear (the FIRMS not-all-clear framing), while a region Google does not cover (HTTP 404) renders a distinct `ℹ️ No alert coverage for this location` that states plainly it is **not** an all-clear. The design originally gave both one message on the assumption that Google returns the same shape for each; live testing disproved it — India, Kenya, Hong Kong and the open ocean all 404 while Australia, Japan, Taiwan, Mexico and Brazil answer 200 — so a user asking about Mumbai during monsoon season was being shown a green check mark for a question that was never asked. Rendering is a fourth CAP-shaped renderer kept deliberately close to the MeteoAlarm one and reusing the same severity ranking, emoji, 10/25 display caps and remainder note (Google's severity enum is exactly NOAA's): per alert a severity/urgency/certainty line, area name, effective and expiry times rendered **in the alert's own `timezoneOffset`** per the times-as-issued doctrine, description verbatim at `full`, instructions at `standard`+`full`, and safety recommendations at `full`. **Attribution is mandatory in two layers** and both render: the exact required string `Source: Includes weather data from Google` in the footer, and a per-alert `**Source:**` line naming the original publisher with its authority URI. **Key hygiene follows the FIRMS threat model** because the key rides in the URL query string: the service never logs or throws a request URL or a raw axios error, every thrown error is a fixed pre-written string, logs carry only `{ status, code }`, and unit tests assert a configured key appears in no thrown message and no logger call argument. Responses are cached **in memory only** for 5 minutes per location and never persisted, a deliberate reading of the Google Maps Platform terms — 5 minutes is the TTL the server already uses for every other alert source, since alert volatility is alert volatility regardless of source. There are no retries, matching the GeoMet and MeteoAlarm services. **Without a key the output is byte-for-byte unchanged**: verified by diffing built-dist `get_alerts` output for Sydney (the elsewhere branch itself), a US point, Berlin (MeteoAlarm, which returned real DWD warnings during the sweep rather than a vacuous empty), and Toronto (GeoMet, which also re-locks the CONUS-box overrun) against the v1.22.0 base with no key set — all four identical — and locked by `alerts-routing.test.ts`, `alerts-detail.test.ts`, and `alert-sorting.test.ts` passing unedited, since the new service parameter is optional and trailing and those files pass at most seven arguments. Deliberately out of scope: every other Google Weather API endpoint (forecast, current, history, minute-nowcast), polygon rendering or point-in-polygon filtering, `languageCode` as a tool parameter (pinned `en`; Google translates only the title anyway), key reporting in `check_service_status`, persistent caching, and any change to the NOAA/GeoMet/MeteoAlarm paths. Note that like the pollen key this one is **not a free registration** — Google requires a Cloud billing account with a payment method even for the free tier, and a key restricted to the Pollen API will *not* work here (the Weather API must be enabled and the key unrestricted or Weather-restricted); see [`docs/GOOGLE_WEATHER_KEY_SETUP.md`](./docs/GOOGLE_WEATHER_KEY_SETUP.md). **Live-verified against a real key**, which passed the free-tier gate — the Weather API has exactly one SKU ("Weather Usage", `9DB8-727A-ACFE`, Essentials tier, **10,000 free events/month**), so alerts bill under it and there is no separate alerts SKU — and then corrected **six** things the published documentation got wrong, each now locked by a regression test. **The response array field is `weatherAlerts`, not `alerts`**: reading the documented name returned an empty array for every location on Earth, so the feature would have shipped silently doing nothing. **`severity`/`urgency`/`certainty` are SCREAMING_CASE** (`"SEVERE"`), not the CAP title case the design assumed was "exactly NOAA's" — every alert would have ranked `Unknown` and rendered a grey marker, collapsing the severity sort. **`timezoneOffset` is a seconds duration** (`"28800s"`), not `±HH:MM` — every effective and expiry time would have silently rendered in UTC, shifting a safety-critical figure rather than failing loudly. **`safetyRecommendations` holds objects** (`{ directive, subtext }`) while its sibling `instruction` holds plain strings. **`dataSource` is `{ publisher, name, authorityUri }`** with no `fullName`. And — the pollen-T6 deviation repeating almost exactly — **an uncovered region answers HTTP 404 `NOT_FOUND`, not the `regionCode`-only HTTP 200 the docs described**; that fell through to the generic-status branch and *threw*, which under the contract-not-garnish posture meant a mid-Pacific point surfaced a hard error while the "don't re-probe uncovered regions" cache never populated. It now resolves to no-data and caches, matched on the message rather than the status so a genuinely malformed request still errors instead of being cached as "no alerts here". Live sampling also showed field presence varies widely by publisher — one PAGASA alert carried no severity, no times, and no instructions at all — so the CAP line is now omitted entirely rather than rendering `Unknown | Unknown | Unknown`. The rejected-key mapping was confirmed exactly as designed (HTTP 400 carrying `API key not valid` / `API_KEY_INVALID`), the routing invariant was proven live (a valid key set, `LOG_LEVEL=0`: the US, Berlin, and Toronto requests produced **zero** Google log lines and zero Google attribution), and the key string was verified to appear in no driver output, no log, nowhere in the repo, and nowhere in git history. One upstream fact is recorded but not acted on: the response carries a `nextPageToken`, so pagination exists where the docs listed none — nothing was truncated in testing against the 10/25 display caps, but a heavily-warned location could under-report. (`src/services/googleWeather.ts`, `src/types/googleWeather.ts`, `src/handlers/alertsHandler.ts`, `src/handlers/weatherSummaryHandler.ts`, `src/config/api.ts`, `src/index.ts`)

### Documentation
- **`docs/GOOGLE_WEATHER_KEY_SETUP.md`** - A sibling of the pollen setup guide covering the console walk-through for the Weather API key: project, billing, enabling the **Weather API** specifically, key restriction (Application restrictions **None**, API restrictions **Weather API**) and per-day quota capping, with an explicit section on why an existing Pollen-restricted key cannot be reused and what to do instead. Carries the same `**Last verified:**` freshness stamp convention and is now stamped **live-verified**, the walkthrough having been walked in the console during provisioning — which corrected one of its own steps: for Maps Platform keys the **API restrictions** control lives on the *Google Maps Platform → Credentials* page, not *APIs & Services → Credentials*, and APIs that aren't enabled on the project don't appear in its "Select APIs" list at all (the failure mode that later makes a working key look rejected).

## [1.22.0] - 2026-08-18

### Added
- **Global pollen fallback on `get_air_quality` (optional `GOOGLE_POLLEN_API_KEY`)** - Pollen has been Europe-only since it shipped in v1.18.0, and not by choice: it rides the CAMS *European* model on the air-quality endpoint the tool already calls, which returns real grains/m³ in Europe and HTTP 200 with every species null everywhere else. US users — most of the install base — got nothing, and the tool description said so. An optional key now fills that gap with Google's Pollen API: when a `GOOGLE_POLLEN_API_KEY` is configured **and** all six CAMS species come back null, `get_air_quality` renders a grass/tree/weed **Universal Pollen Index** (0–5) with category labels and an in-season plant list for the ~65+ countries Google covers, including the United States. **Europe is untouched** — it keeps the richer keyless per-species grains/m³ data and never contacts Google, which protects both the monthly quota and the privacy posture. The trigger is the all-six-null gate, so *partial* European coverage also stays keyless: one real species is coverage. To guarantee the trigger and the render can never drift apart, both now read the same extracted `finiteCamsPollen` helper. **The Google data is garnish, not contract** (the ACIS/records precedent): the entire fetch sits in one try/catch and the air-quality call never fails because of it — a quota error, timeout, network failure, uncovered country, or empty response all degrade silently to today's no-section behavior. The single exception is a **rejected key**, which renders one note (`*Note: GOOGLE_POLLEN_API_KEY was rejected; global pollen data is unavailable.*`) on the wildfire-F3 disclosure precedent, because silence would hide a misconfiguration forever from a user who deliberately configured a key. Out-of-season types are omitted rather than rendered as zero (Google drops the index object entirely for them), while a zero index that *is* present renders as a meaningful "none detected", mirroring the existing CAMS olive-0 rule. The rendered footer carries the exact string `Source: Includes pollen data from Google`, which the Pollen API policies require to appear on or next to the data. **Key hygiene follows the FIRMS threat model**, because the key rides in the URL query string: the service never logs or throws a request URL or a raw axios error, every thrown error is a fixed pre-written string, logs carry only `{ status, code }`, and coordinates go through `redactCoordinatesForLogging` — with unit tests asserting a configured key appears in no thrown message and no logger call argument. Responses are cached **in memory only** for 6 hours per location and never persisted, a deliberate and disclosed reading of the Google Maps Platform terms; an uncovered region caches a null sentinel so it isn't re-probed every call. There are no retries — garnish must not add latency on failure. **Without a key the output is byte-for-byte unchanged**: verified by diffing built-dist `get_air_quality` output for a US point (Kansas City) and a European point (Berlin) against the v1.21.0 branch base with no key set, and locked by `air-quality-pollen.test.ts` and `air-quality-forecast.test.ts` passing unedited — the new service parameter is optional and trailing, so the keyless path is the old path by construction. Deliberately out of scope: the multi-day Google pollen forecast (day 1 only), health-recommendation strings, per-plant deep detail, key reporting in `check_service_status` (matching FIRMS, which reports none), and any persistent caching. Note that unlike the NCEI and FIRMS keys, this one is **not a free registration** — Google requires a Cloud billing account with a payment method even for the free 5,000 lookups/month tier, which is why it stays strictly optional and is never described as simply "free"; see [`docs/GOOGLE_POLLEN_KEY_SETUP.md`](./docs/GOOGLE_POLLEN_KEY_SETUP.md). **Live-verified against a real key**, which confirmed the rejected-key mapping exactly (HTTP 400 carrying both `API key not valid` and `API_KEY_INVALID`) and corrected one wrong assumption: an **uncovered region answers HTTP 400 `INVALID_ARGUMENT` with "Information is unavailable for this location", not the HTTP 200 with an empty payload the design expected**. The rendered outcome was already right either way (silent no-section), but because that answer *threw*, the "don't re-probe uncovered regions" cache was never populated and such a location re-queried Google on every single call — burning the very quota the 6-hour TTL exists to protect. That answer now resolves to no-data and caches, matched on the message rather than the status so that a genuinely malformed request still surfaces as an error instead of being silently cached as "no pollen here" for six hours. Live verification also showed the upstream shape is subtler than documented: `indexInfo` presence is **independent of `inSeason`** — a type can report `inSeason: false` yet carry a real index, while another omits both — so the render guards on the index value being finite and shows "in season" only when Google actually says so. (`src/services/googlePollen.ts`, `src/types/googlePollen.ts`, `src/handlers/airQualityHandler.ts`, `src/config/api.ts`, `src/config/cache.ts`, `src/index.ts`)

### Documentation
- **README "Optional API keys" section + standing key policy** - The README's headline promises ("zero API keys, zero signup, zero cost"; "no credit card"; "No API keys, tokens, or accounts needed") were true for the default configuration but had no single honest caveat, while the three optional keys were scattered across an env-var row, a prose aside, and nothing at all. They now consolidate into one **Optional API keys** section that leads with the default-works-keyless framing, then states plainly for each key what it adds, what still works without it, and what it actually costs to obtain — including that the Google Pollen key requires a billing account and is therefore *not* a free registration like NCEI and FIRMS. The section also records the **standing key policy** (mirrored into the planning index so future feature triage inherits it): optional keys must always have a usable free tier, no tool will ever *require* a key, and features that would require a *paid* key are out of scope absent significant demand for that specific service.

## [1.21.0] - 2026-08-18

### Changed
- **Climate normals hardening (`include_normals`)** - `include_normals` has been global since v1.2.0 — NCEI is tried only when an `NCEI_API_TOKEN` is set *and* the point is in the US, and everything else falls back to 1991–2020 normals computed from the Open-Meteo archive for any coordinates on Earth. Since the project ships keyless, that "fallback" is the path virtually every caller is already on, US included. The planning index and the coverage roadmap both still listed normals as a US-only gap; both were stale, and what was left was not a coverage feature but a hardening pass on the path everyone uses. **One archive pull per location, not per date:** normals were cached per `(lat, lon, month, day)` — up to 366 keys per location in an LRU capped at 1,000 entries, where each eviction cost a full 30-year refetch. The service now fetches `1991-01-01`…`2020-12-31` **once per location** and computes all 366 `"MM-DD"` slots in a single pass, caching the table under a new `CacheConfig.ttl.normals` entry (the TTL was previously hardcoded at two call sites). Live-verified at **+2.5 % bytes** over what a *single* date cost before, so every subsequent date at that location — and the whole `get_weather_summary` fan-out — is a cache hit; a cache eviction now costs one pull instead of up to 366. The old "fetch only the target month ±1" comment was removed with the code: the range was contiguous, so the API returned every interior day of all 30 years anyway and the optimization was illusory. **A real averaging bug is fixed:** sample filtering tested `!== undefined`, so Open-Meteo's JSON `null`s reached the sum, where `sum + null` coerces to `+ 0` and quietly dragged means *down* at any location with archive gaps. Means now use only non-null samples, a slot needs at least 15 of 30 years to render at all (**Feb 29** carves out at 6, since only 8 leap days exist in the period, and it now yields a real leap-day mean rather than nothing), and an all-null response caches an all-unavailable table so an ocean point never refetches per date. **Rate-limit posture:** Open-Meteo weights archive calls by period length. Concurrent requests for the same location now share one in-flight pull instead of racing, and a 429 is retried once after ~2 s. Normals remain garnish throughout — every failure path still ends at the unavailable note and never fails the parent forecast or current-conditions response. **AK/HI/PR now reach NCEI:** the NCEI gate used a private contiguous-US box, so a token holder in Anchorage or Honolulu silently never got official station normals; it now uses the shared `isInUS` predicate the records line already used. **Rendering:** five near-identical blocks across two handlers collapse into one shared helper, which also fixes a drift — the success path rendered `## 📊 Climate Context` while every failure path rendered `## Climate Normals`, one section under two names depending on whether the data arrived. Normals are now stored as unrounded floats with all rounding at render. **Imperial output is byte-identical** (verified by diffing built-dist Kansas City output against the branch base); **metric values may differ by up to 1° as displayed**, because the old path rounded °C→°F to integers at compute time and metric users then paid a lossy °C→°F→int→°C round-trip — that is the fix, not drift (Paris live: normal high 24 °C → 25 °C, normal precipitation 1 mm → 0.9 mm). Finally, the international guarantee is actually tested: the non-US normals test accepted *either* a rendered section *or* the unavailable note, so it passed even if non-US normals broke entirely; it now asserts the section renders. (`src/utils/normals.ts`, `src/services/openmeteo.ts`, `src/config/cache.ts`, `src/handlers/forecastHandler.ts`, `src/handlers/currentConditionsHandler.ts`)

### Added
- **Single-model ensemble spread on `get_forecast` (`ensemble_spread: true`)** - `compare_models` (above) answers "do the models agree?"; this answers the sibling question it cannot: **"how confident is the model itself?"** A global ensemble runs the same model many times from perturbed initial conditions, and the spread of those members is the model's own uncertainty estimate — one that widens with lead time in a way five deterministic models cannot show (5 samples versus 50). The flag returns a **member-spread confidence view** built from one fixed model, **ECMWF IFS 0.25° (ENS)** — 50 perturbed members plus a control run, fetched in a single keyless call to Open-Meteo's Ensemble API. Following the same summarize-don't-dump philosophy as the comparison and GloFAS river discharge, it **never renders fifty forecasts**: each day gets a High/Moderate/Low confidence label, the p25–p75 interquartile band for the daily high and low with the median, how many members produce measurable precipitation with the amount range **across the wet members only**, a typical wind band, and a conditions consensus naming a runner-up bucket when it holds at least a quarter of members. Every rendered range is the interquartile band rather than the absolute envelope: with 50 members the extremes are single outlying runs, and min–max would read as far more uncertainty than the ensemble actually carries — `detail: "full"` adds the envelope as its own line for readers who want it, and `detail: "summary"` collapses to one line per day. The **control run renders as a headline reference but is excluded from every statistic, fraction, band, and trimming decision**, exactly as `best_match` is in the comparison: it is the unperturbed higher-weight run, not an equal-probability member. Because it is extracted from the unsuffixed series by a separate function and never merged into the member series, that exclusion is structural rather than a filter that could be forgotten. The honest framing is in the output, following the FIRMS hotspots-not-incidents and Fosberg derived-not-official precedents: **member fractions are raw model output, not calibrated probabilities** — a confident ensemble can still be wrong — and the confidence labels and spread bands are disclosed as project heuristics. `precipitation_probability_max` is deliberately never requested: on the ensemble endpoint it returns HTTP 200 with all-null control *and* member arrays, because probability is *derived from* ensembles rather than published by them — the wet-member fraction computed here IS that product. Ragged horizons are handled from real data rather than assumption: ECMWF's daily data ends around day 14, so `days: 16` renders 14 days and trims the rest under a note, while interior gaps are retained and render with their reduced member count. Fewer than two perturbed members, or nothing left after trimming, raises an error rather than presenting a one-member "distribution". Interactions are settled deliberately: `ensemble_spread` and `compare_models` are **mutually exclusive** (distinct products, distinct requests), and `granularity: "hourly"` and `source: "noaa"` are **validation errors** thrown before any request — silently returning a plain forecast to someone asking how certain the forecast is would be dishonest — while `include_normals`/`include_astronomy`/`include_severe_weather`/`include_precipitation_probability` are silently ignored. At US points the spread is used too, with a footer disclosure that the NOAA/NWS point forecast is not the model being spread; NOAA is never contacted on this path. `get_weather_summary` **strips** the flag. **Requests without the flag are byte-for-byte unchanged** (verified by diffing built-dist output for US, non-US, normals, astronomy, hourly, and `compare_models` requests against the branch base, and locked by `forecast-fallback.test.ts`, `forecast-model-comparison.test.ts`, `astronomy.test.ts`, `normals.test.ts`, `almanac-handler.test.ts`, and `weather-summary-handler.test.ts` all passing unedited): the spread uses a separate service method on a separate host, a separate five-variable request, and a distinct cache namespace, leaving `getForecast` and `getModelComparison` untouched. The member count shown always comes from the response rather than the documented constant. Deliberately out of scope: caller-selectable ensemble models, hourly member spread, combining with `compare_models` in one output, and any probability calibration or skill claim. (`src/utils/ensembleSpread.ts`, `src/services/openmeteo.ts`, `src/types/openmeteo.ts`, `src/handlers/forecastHandler.ts`, `src/handlers/weatherSummaryHandler.ts`, `src/index.ts`)

- **Multi-model forecast comparison on `get_forecast` (`compare_models: true`)** - "How confident is this forecast?" was a natural assistant question the server could not answer: `get_forecast` returned one deterministic forecast with no uncertainty signal, and models disagree exactly when uncertainty matters most — storm tracks, rain/no-rain days, temperature swings. The flag now returns a **model-agreement view** built from five global models fetched in a single Open-Meteo request: **GFS** (NOAA/NCEP), **ECMWF IFS**, **ICON** (DWD), **GEM** (ECCC), and **UKMO** (UK Met Office). Following the `formatEnsembleForecast` precedent set by GloFAS river discharge, it **summarizes agreement and divergence rather than dumping five forecasts**: per-day temperature spread with an agreement band (tight/moderate/divergent), how many models predict measurable precipitation with the amount range across the wet models, wind ranges, and a conditions consensus naming up to two dissenting models. Each day carries an overall Good/Moderate/Low agreement label, and a divergent day names the responsible model ("driven by ICON") **only** when removing it actually drops the band a level — otherwise it honestly reports the models as broadly split rather than scapegoating one. Open-Meteo's `best_match` blend renders as a headline reference line but is **excluded from every statistic, band, participation count, and trimming decision**: it is a blend of (largely) these same models, so counting it would double-count and artificially tighten every spread. The honest framing is in the output, following the FIRMS hotspots-not-incidents and Fosberg derived-not-official precedents: spread is a *proxy* for uncertainty, not a guarantee — a tight spread can still be wrong — and model run times differ and are not shown. **Every live-verified null mode is handled distinctly**, because a model returning HTTP 200 with all-null arrays is real (the Flood-API/pollen precedent): an all-null model is dropped before any statistics and disclosed by name; a model missing one product still participates in the others (UKMO publishes no precipitation probability at all, so that count is legitimately lower and the output says so); and ragged horizons (ECMWF ~14 days, GFS 15 of 16 requested) produce per-day "(N of 5 models)" counts with trailing days below 2 models trimmed under a note, while interior gaps are retained. Fewer than two surviving models raises an error rather than presenting a one-model "comparison". Interactions are settled deliberately rather than left implicit: `granularity: "hourly"` and `source: "noaa"` are **validation errors** (the comparison IS the requested product, so silently returning a plain forecast would be dishonest — unlike garnish flags, which are ignored); `include_normals`/`include_astronomy` are silently ignored; `include_precipitation_probability: false` composes; and `detail` gives one line per day, the full blocks, or additionally compact per-model value lines. At US points the comparison is used too, with a footer disclosure that the NOAA/NWS point forecast is not among the compared models (`gfs_seamless` represents the US global model) — NOAA is never contacted on this path. `get_weather_summary` explicitly **strips** the flag, since a comparison block is the wrong shape inside a summary. **Requests without the flag are byte-for-byte unchanged** (verified by diffing built-dist output for a US and a non-US point against the v1.20.0 branch base, and locked by `forecast-fallback.test.ts`, `astronomy.test.ts`, `normals.test.ts`, `almanac-handler.test.ts`, and `weather-summary-handler.test.ts` all passing unedited): `getForecast` keeps its exact request params, cache key, and TTL, and the comparison uses a separate service method, a separate six-variable request, and a distinct cache namespace. Agreement bands, the precipitation threshold, and the weather-code buckets are disclosed in code as project heuristics, not published standards. Deliberately out of scope: caller-selectable models (regional models break the anywhere-on-Earth contract), hourly comparison, and single-model ensemble spread. (`src/utils/modelComparison.ts`, `src/services/openmeteo.ts`, `src/types/openmeteo.ts`, `src/handlers/forecastHandler.ts`, `src/handlers/weatherSummaryHandler.ts`, `src/index.ts`)

### Fixed
- **Test suite: METAR climate-normals fixture no longer fails around local midnight** - `tests/unit/metar-handler.test.ts` built its ACIS records slot from `new Date()` while the handler derives the slot from the *observation's* timestamp, so for roughly the first 20 minutes after local midnight the two landed on different calendar dates and the test failed for reasons unrelated to anything under test. The fixture now derives its date from the observation it feeds the aviation fake. Test-only — no product behavior changes. (`tests/unit/metar-handler.test.ts`)

## [1.20.0] - 2026-08-14

### Added
- **Global `get_wildfire_info` (NASA FIRMS)** - The last US-only safety tool now routes by **country**, the same way `get_alerts` does: US points keep the NIFC/WFIGS named-incident path byte-for-byte unchanged (verified by diffing built-dist Sacramento output against `main`, and locked by `tests/unit/wildfire-handler.test.ts` passing unedited), while everywhere else returns **NASA FIRMS satellite fire detections** (VIIRS Suomi NPP, near real-time — detections land within ~3 h of overpass). FIRMS returns *hotspots*, not managed incidents — no fire names, sizes, or containment — so the output frames them honestly: detections are clustered (greedy FRP-descending, 2 km centroid radius, deterministic), each cluster reporting count, distance + 16-point bearing, peak fire radiative power (MW), newest-detection age, day/night mix, confidence summary, and satellite; a header disclosure states that detections may be industrial heat sources, gas flares, or agricultural burns; and a no-detections result carries an explicit not-all-clear caveat (cloud cover hides fires; small/new fires evade detection) instead of reading as safe. The safety assessment reuses the NIFC distance tiers keyed on the nearest cluster, with no containment logic (FIRMS has none). **Keyless-first:** with zero configuration the tool works globally from FIRMS' keyless 24 h regional flat CSV files (a conservative inset picks the right regional cut — 9 KB–5.2 MB — falling back to the ~10 MB `Global` file whenever a point isn't comfortably inside one, e.g. the Middle East gap or the US–Canada border band; parsed rows are cached per region file for 30 min, so repeated queries across a region cost one fetch). An optional free `FIRMS_MAP_KEY` upgrades to targeted Area-API bbox queries and `day_range` 1–5; because the Area API counts calendar UTC days while the flat files are rolling, the keyed path requests one extra day and filters to the true rolling window so "last 24 h" stays honest. A rejected key falls back keyless with a disclosure note; `day_range > 1` without a key serves 24 h data plus an upgrade note; the key is never present in any thrown message or log line (structurally enforced and unit-tested). New `source` parameter (`auto`/`nifc`/`firms`) with deliberately **no cross-fallback** — incidents and detections are different claims; `source: "firms"` works in the US too, useful for fires not yet catalogued in WFIGS. Country resolution reuses the cached country-level Nominatim reverse lookup, so Toronto and Vancouver (inside the deliberately sloppy CONUS boxes) now correctly route to FIRMS. Both CSV shapes the two FIRMS paths emit (14-column Area API with abbreviated confidence and unpadded times; 13-column flat files, spelled-out and zero-padded) are parsed by header name, never by position. **Routing correctness, from the pre-release review:** NIFC coverage is keyed on an evidence-gated allowlist (`us`, `pr`, `vi`, `gu`) rather than the bare string `'us'`, so Puerto Rico, the US Virgin Islands, and Guam keep the named-incident path they had before this release — the territory set was confirmed against what WFIGS actually publishes (all-years `POOState` values carry `US-GU`/`US-VI`/`US-PR` and none for American Samoa or the Northern Marianas, which route to FIRMS). A forced `source: "nifc"` outside that coverage no longer prints `✅ No active wildfires found` over a place NIFC does not watch: the empty result states that NIFC/WFIGS tracks US incidents only, that this is an absence of coverage rather than an all-clear, and points at `source: "firms"` — still with no cross-fallback. And the keyed bbox now *slices* longitude across the antimeridian instead of clamping it (two disjoint queries meeting at ±180, merged before clustering), so a 500 km query near the dateline no longer silently drops everything the keyless path finds. (`src/services/firms.ts`, `src/utils/firmsHotspots.ts`, `src/types/firms.ts`, `src/handlers/wildfireHandler.ts`, `src/config/api.ts`, `src/config/cache.ts`, `src/index.ts`, `.env.example`)

- **Global fire weather on `get_current_conditions` (computed Fosberg index)** - `include_fire_weather` was US-only: outside the US it rendered a two-line stub and computed nothing. It now returns a **Fosberg Fire Weather Index** computed by this server from the current temperature, relative humidity, and sustained wind already in hand, plus a dryness-context block (vapour-pressure deficit in kPa, topsoil moisture in m³/m³). The roadmap premise turned out to be wrong and is corrected here: `src/utils/fireWeather.ts` held no formulas to reuse — it is an *interpretation* layer over five series NOAA pre-computes on its gridpoint API — so nothing in the codebase computed a fire-weather index before this. The distinction is carried in the output rather than hidden: the section closes with *"Derived by this server from Open-Meteo model data — not an official fire-danger rating. Heed warnings from your national fire authority."*, the same way rivers distinguish gauge from model and current conditions distinguish station from model. **The US path is byte-for-byte unchanged** (verified by diffing built-dist Denver output against the branch base, both with and without the flag, and locked by `tests/unit/fireWeatherContext.test.ts` passing unedited): `getFireWeatherContext`, with its US geography boxes and northern-hemisphere seasonality, is never called on the global path, so the index is hemisphere-proof by construction — it reflects conditions actually measured, not a guess from the calendar. Requests without the flag are byte-identical everywhere, since the two extra request variables (`soil_moisture_0_to_1cm`, `vapour_pressure_deficit`) are appended only when fire weather is asked for, and the current-conditions cache key incorporates the flag so a non-fire response is never served to a fire-weather request. Values arrive in the caller's preferred units (Open-Meteo converts server-side), so they are normalized back to the fixed °F/mph the index needs before computing — no second fetch, and the index is identical whether you ask in metric or imperial (verified live in Milan). Open ocean returns HTTP 200 with null dryness fields, which drop their lines; a missing core input renders an explicit unavailable note, never `NaN`. Works in the US too via `source: "openmeteo"` (the rivers/FIRMS precedent). Band boundaries are disclosed in the code as project heuristics, not an agency scale. **Null-safety and blast radius, from the pre-release review:** the unavailable note now depends only on whether an input is missing, never on the caller's unit preference — Open-Meteo returns `null` (not `undefined`) for absent values, and under metric the null used to survive unit conversion (`celsiusToFahrenheit(null)` → 32) and render a fabricated `2 (Low)` index where imperial correctly rendered the note. The three core fields are typed nullable and guarded with `!= null` throughout, so a null omits its line rather than displaying a converted zero anywhere in the conditions block. The two extra request variables are also best-effort now, matching how this codebase treats every other enrichment: if Open-Meteo ever rejects them for the model at some coordinate, the request is retried once without them instead of failing the whole `get_current_conditions` call, and the section simply renders without its dryness context. Deliberately out of scope this release: Haines globally (needs pressure-level variables) and Fosberg on the METAR source — whose note now points at *both* index routes (`source: "noaa"` in the US, or omitting `source` for the computed index elsewhere) rather than only at NOAA, which would reject the non-US callers most likely to read it. (`src/utils/fireWeather.ts`, `src/utils/units.ts`, `src/services/openmeteo.ts`, `src/types/openmeteo.ts`, `src/handlers/currentConditionsHandler.ts`, `src/index.ts`)

## [1.19.0] - 2026-08-13

### Added
- **Composited radar maps on `get_weather_imagery` (`composite: true`)** - The tool returned tile *URLs*, and a RainViewer tile is a transparent precipitation overlay: with no base map underneath it renders as geography-free colored blobs, or — over dry skies — a fully blank square that reads as a broken link. `composite: true` now returns a **finished picture** instead: the radar overlay rendered onto a NASA GIBS base map (`OSM_Land_Water_Map` land/water plus `Reference_Features_15m` coastline/border outlines) with a high-contrast crosshair at the requested location, attached as an MCP image content block alongside the existing text (`[text, image]`). The map is **centered on the requested coordinates** rather than aligned to the upstream tile grid — a tile-aligned composite drops the location wherever it happens to fall inside its tile, which in live testing put a saved location 36 px from the edge of its own map. The pipeline works in one shared global pixel space (RainViewer's 512px tiles at zoom *z* and the GIBS 256px tiles at zoom *z+1* describe the same grid), assembles whichever tiles cover a 512×512 window around the point, and crops to it; output size, zoom, and payload are unchanged, and longitude wrap at the antimeridian and clamping at the poles are both handled. The assistant always receives the image and can describe the actual weather pattern; whether it renders inline depends on the client, and text-only clients ignore the image block per protocol and lose nothing. Compositing is pure JS — `pngjs` is promoted to a runtime dependency (zero transitive deps, same bar `astronomy-engine` met in v1.16), with no native modules and no new API key. Radar/precipitation only, latest observed frame only: `animated: true` keeps its frames URL-based and attaches just the newest one (13 composited frames would be a multi-megabyte payload), and `type: "satellite"` returns an explanatory note rather than an error, since GeoColor is already a complete picture. Live-measured payloads run 30–97 KB PNG / 40–129 KB base64 at radar zoom 6 — an order of magnitude under the 1 MB defensive cap. **The composite is garnish, never contract:** any failure in the path (unparseable tile URL, tile fetch, decode, over-cap encode) logs a warning and returns the normal URL-based text output with a one-line note, so the tool call never fails because compositing failed. Requests without `composite` are byte-for-byte unchanged (verified by diffing built-dist output against `main`). Base tiles cache 24 h, composites 10 min. (`src/services/basemap.ts`, `src/utils/composite.ts`, `src/handlers/weatherImageryHandler.ts`, `src/types/imagery.ts`, `src/index.ts`)
- **Interactive-map link on `get_weather_imagery`** - Raw tile URLs are transparent precipitation overlays with no base map underneath — standalone they render as colored blobs (or a blank square where dry), and RainViewer frames expire after ~2 hours. The output now always appends a first-party browser viewer that layers them properly: RainViewer's live map (`map.html?loc=lat,lon,zoom`) for radar/precipitation, NASA Worldview (`?v=` extent, latitude clamped at the poles) for satellite. Both URL formats verified against first-party sources 2026-08-13. (`src/handlers/weatherImageryHandler.ts`, `src/index.ts`)
- **International weather alerts on `get_alerts` (Canada + Europe)** - The most prominent remaining US-only safety tool now routes by **country**: US points keep the NOAA path byte-for-byte unchanged (verified by diffing built-dist Seattle output against `main`, and locked by `tests/unit/alerts-detail.test.ts`/`alert-sorting.test.ts` passing unedited), Canadian points get Environment and Climate Change Canada alerts from the keyless MSC GeoMet OGC API Features collection (native bbox, real polygons, `status_en: "ended"` items filtered), and points in the 38 EUMETNET MeteoAlarm member countries get their national met service's official warnings from the country's keyless CAP JSON feed — every slug in the membership map live-verified on 2026-08-13 (one corrected: North Macedonia's live slug is `republic-of-north-macedonia`). Everywhere else returns a clean not-covered message naming the region instead of a wrong-country NOAA error. Because alert authority is jurisdictional rather than geometric, coordinate-only requests resolve their country via a new **country-level Nominatim reverse lookup** (`zoom=3` — the privacy-minimal "which country" question; cached permanently on ~1.1 km rounding, open-ocean "no country" results included); a saved location or geocoded `city_name` that already knows its country skips the lookup entirely. The reverse answer **wins over the `isInUS` bounding boxes**, which deliberately overrun the border — Toronto and Vancouver now correctly route to ECCC instead of a wrong-country NOAA query — while a no-country answer (US coastal waters) still falls back to `isInUS`, preserving NOAA marine alerts offshore. MeteoAlarm feeds ship every language variant and days of expired items (Germany: 161 published, 51 actually active), so warnings select the English `info` entry (fallback: first), and expiry + `Update`-chain supersession are filtered **at read time** on every call — a cached list never serves a warning that expired since it was cached. Feeds are large (Germany 2.76 MB) and cached 5 minutes, parsed once. Renderers honour the licence terms as terms: CAP text and `alert_text_en` verbatim, issue times always shown in the offsets the source published (both new paths skip NOAA's station-timezone side-call), attribution footers name "EUMETNET – MeteoAlarm (national warnings: <service>)" and "Environment and Climate Change Canada (MSC GeoMet)". European output carries an explicit country-level-granularity coverage note; display caps disclose the remainder (`standard` top 10, `full` top 25, `summary` counts by severity/colour); `active_only: false` notes that historical alerts aren't available outside the US instead of erroring. `get_weather_summary` drops its US-only alerts short-circuit — the alerts section now dispatches everywhere and renders real warnings (Paris) or the handler's own not-covered message (Sydney). Rest-of-world (WMO SWIC/Alert-Hub) was evaluated and is not production-usable — deliberately out of scope. (`src/services/meteoalarm.ts`, `src/services/geomet.ts`, `src/services/nominatim.ts`, `src/types/meteoalarm.ts`, `src/types/geomet.ts`, `src/handlers/alertsHandler.ts`, `src/handlers/weatherSummaryHandler.ts`, `src/utils/locationResolver.ts`, `src/config/cache.ts`, `src/index.ts`)
- **`examples/` folder — real prompts, real output** - Eight conversation-first scenario files (Tokyo trip planning, Oklahoma City severe weather, Sydney boating, Paris METAR + pollen, Memphis/Manaus rivers, Denver wildfire, Berlin 1945 + Chicago normals, Lake Tahoe saved locations) showing a user prompt, the answer Claude Code gave, and the verbatim server output behind it in collapsible blocks. All 17 tools are covered (matrix in `examples/README.md`). Raw-output blocks are captured over the real MCP protocol from `dist/index.js` and regenerate in place with `npm run examples` (`scripts/capture-examples.mjs`, same client pattern as the stress harness; the saved-locations scenario runs against a scratch `HOME` so it never touches a real `~/.weather-mcp/`). Linked from the README's prompt list and Documentation section.

## [1.18.0] - 2026-08-13

### Added
- **Pollen levels on `get_air_quality` (European locations)** - Current pollen for six species (alder, birch, grass, mugwort, olive, ragweed) in grains/m³, rendered automatically when the data exists. The values come from the CAMS European model on the same Open-Meteo air-quality endpoint the tool already calls, so there is no new provider, key, or tool — the marginal cost is six extra current-block request variables (the hourly forecast fetch stays trimmed to the three variables it reads, per v1.13). Coverage is Europe-only: non-European points return HTTP 200 with every species null (verified live — real values in Berlin/London, all-null in Michigan/Tokyo), so the section renders only when at least one species carries a real value and non-European output is byte-identical to before. In-season zeros ("none detected") do render. Unblocks the long-parked FE §6.1 idea, whose "no free API" blocker went stale. (`src/services/openmeteo.ts`, `src/handlers/airQualityHandler.ts`, `src/index.ts`)
- **Worldwide station observations via `source: "metar"` on `get_current_conditions`** - Outside the US this tool had never returned an observation: it returned a model, and the footer said so. NOAA's Aviation Weather Center publishes decoded METARs worldwide as keyless JSON, so `source: "metar"` now returns real instrument readings from real airport stations on every continent — verified live against KBFI (Seattle), EGLC (London), HKNW (Nairobi), YSSY (Sydney), BIRK (Reykjavik), and KGDW (Michigan). Works in the US too, as a second opinion with flight category and the raw METAR. Because a METAR is a measurement *at an airport* while Open-Meteo is an estimate *at the caller's exact coordinates*, the two answer different questions and there is deliberately no auto-routing: **`auto` is byte-for-byte unchanged** (verified by diffing built-dist output against `main` for a US and a non-US point), and the METAR branch is reachable only on explicit request. Station identity, distance, 16-point bearing, elevation, and observation age are always shown, since they are what make the reading interpretable; caveat lines appear for a far station (100–250 km), a stale observation (90 min – 6 h), and off-cycle `SPECI` reports. Absent fields are omitted rather than blanked — wind gusts appear in 14% of reports and present-weather in 8% — and `visib: "10+"` keeps its qualifier instead of being flattened to a bare 10. No station within 250 km yields a friendly message, not an error and not a silent fallback. `include_normals` is supported; `include_fire_weather` renders a one-line note, since Haines and transport wind need NOAA gridpoint data a METAR does not carry. Keyless, no signup, 10-minute cache. (`src/services/aviationWeather.ts`, `src/types/aviationWeather.ts`, `src/utils/metarStation.ts`, `src/handlers/currentConditionsHandler.ts`, `src/index.ts`)
- **`include_astronomy` parameter on `get_forecast`** - Opt-in almanac block for daily forecasts: each day gains a `**Moon:**` line (phase name, illumination %, moonrise/moonset) and a `**Twilight:**` line (civil/nautical/astronomical dawn and dusk), plus one `**Next full moon:** … · **Next new moon:** …` line per response. Computed locally with the new `astronomy-engine` dependency (MIT, zero transitive deps, ±1 arcminute, validated against USNO times) — no API calls, no cache, no attribution required. Works on both the NOAA path (one block per calendar date, correct even for "Tonight"-first responses) and the Open-Meteo path (after the Sunset line); polar cases render explicit wording ("none (polar day)" / "none (polar night)") instead of dropping fields; all times honor the forecast's IANA timezone and the 12h/24h preference. Hourly granularity ignores the flag, matching `include_normals`. (`src/utils/astronomy.ts`, `src/handlers/forecastHandler.ts`, `src/index.ts`)
- **US record high/low on the `include_normals` path** - For US locations, `get_forecast` (first forecast day) and `get_current_conditions` now append a records line after the climate normals — `**Records for Aug 12:** High 96°F (1977) · Low 49°F (1953) — records since 1945` — sourced from the keyless RCC ACIS API (nearest long-record station, preferring threaded/stitched records; full 366-day table fetched in one call and cached 7 days, station selection 30 days). Records are garnish, never load-bearing: any ACIS failure logs a warning and omits the line, independent of whether the normals fetch itself succeeded. Non-US locations are unchanged (no records line, no ACIS request), matching normals' own US-only NCEI sourcing. Attribution: "Records: NOAA Regional Climate Centers (ACIS)". (`src/services/acis.ts`, `src/types/acis.ts`, `src/utils/records.ts`, `src/handlers/forecastHandler.ts`, `src/handlers/currentConditionsHandler.ts`, `src/index.ts`)
- **Global `get_river_conditions`** - The tool was US-only: it queried NOAA's NWPS gauge network unconditionally, so any non-US location returned nothing useful. It now auto-selects by location, matching the `get_current_conditions` pattern — US coordinates keep the NWPS gauge path exactly as-is (stage, flow, official flood categories, crest history, forecast series), and everywhere else returns Open-Meteo Flood API (GloFAS v4) modeled river discharge. New `source` parameter (`auto`/`noaa`/`openmeteo`) forces a branch; there is deliberately no cross-fallback, since gauge observations and model discharge are different claims. (`src/handlers/riverConditionsHandler.ts`, `src/services/openmeteo.ts`, `src/index.ts`)
- **Channel snapping for model discharge** - GloFAS discharge is modeled per ~0.05° grid cell, and a cell that misses the river channel reports local runoff instead of the river — live probe: Memphis 35.125,-90.075 reads 0.63 m³/s while the cell one step west reads 11,640 m³/s. Each request now probes a 3×3 neighborhood in a single multi-coordinate call and selects the cell with the highest mean discharge over the past 31 days, disclosing the move ("Nearest modeled river channel: ~5 km W of requested point") whenever the winner is not the requested point. Cells with no modeled channel at all return a friendly "no river data" result rather than an error, and a winner under 0.1 m³/s is labeled minor local drainage rather than presented as a river. (`src/utils/riverDischarge.ts`)
- **Discharge presented against its own history and ensemble** - GloFAS publishes no flood-stage thresholds, so model output is framed relative to what it can support: current discharge with a rise/fall trend (relative ±10%), a ratio against the past-31-day mean, and a daily ensemble forecast showing the median inside its p25–p75 band. `detail="full"` adds the min/max envelope and the full requested range; `forecast_days` accepts 1–210 (default 7). Model output carries an explicit "not gauge observations" caveat and the CC-BY attribution required by Open-Meteo. (`src/utils/units.ts`, `src/config/cache.ts`)

### Fixed
- **`save_location` smart updates silently dropped metadata** - Updating an existing alias (e.g. an activities-only update) discarded its saved `description`, `alternateNames`, and `notes`: the handler wrote the raw request values — `undefined` whenever omitted — on both the partial-update and full re-save paths. All three fields now follow the same preserve-when-omitted contract as `activities`: an omitted field keeps its stored value, an explicit `""`/`[]` clears it, and cleared values are never persisted as empty strings/arrays. The live re-test then caught the same drop for `activities` itself on a full re-save with coordinates (its preserve logic only covered the partial-update path), so all four optional fields now share one merge contract on any update to an existing alias. The confirmation output reflects the effective post-merge values, and the tool description states the contract. Found in the 2026-08-13 full-suite live test. (`src/handlers/savedLocationsHandler.ts`, `src/index.ts`)
- **Stale NOAA observations were served as "current" with no age indication** - The NOAA path of `get_current_conditions` returned whatever the first responding station's latest observation was, however old — the live test caught a station dark for 2 days (KMOP) whose Aug 11 reading was presented as current weather. The handler now shows the observation's age beside its timestamp (like the METAR path), retries up to 2 further gridpoint stations when the nearest one's observation is older than 6 hours (noting the substitution: *"Nearest station (KMOP) has not reported since …; showing … instead."*), and appends a stale-observation warning when even the best available reading is over 2 hours old — falling back to the nearest station's data rather than erroring when nothing fresh exists. Thresholds live in `DisplayThresholds.currentConditions`; the fix flows into `get_weather_summary`'s current section automatically. (`src/handlers/currentConditionsHandler.ts`, `src/config/displayThresholds.ts`, `src/utils/timezone.ts`)
- **NOAA recent-date historical responses could truncate silently** - When the reporting station stops mid-window, observations simply end early with nothing saying so. The NOAA recent path now appends *"Observations end \<time\>; the reporting station may have gone offline."* when the newest returned observation precedes the effective end of the requested range by more than the stale threshold. Data is unchanged. (`src/handlers/historicalWeatherHandler.ts`)
- **Fully contained fires drove alarmist wildfire safety assessments** - The escalation tier was chosen by distance alone, so a fire 2.5 km from the live-test point that had been 100% contained for weeks still produced "⚠️ EXTREME DANGER — Evacuate immediately if advised by authorities." The tier now comes from the nearest wildfire with containment below 100%; excluded fires are disclosed (*"Nearest fire (…) is 100% contained and excluded from the danger assessment."*), an all-contained radius renders an AWARENESS-level assessment with a note instead of a danger tier, and the fire list itself is unchanged. (`src/handlers/wildfireHandler.ts`)
- **NOAA marine reports didn't say which water body they describe** - `get_marine_conditions` for a point ~60 miles inland returned a calm "Lake Huron" report with nothing indicating the data describes a distant water body. The NOAA marine path now always opens with *"Conditions describe \<region\> — the nearest covered water body, which may be distant from the requested point."* The Open-Meteo path, which reports for the exact coordinates, is unchanged. (`src/handlers/marineConditionsHandler.ts`)

### Changed
- **`get_historical_weather` documents its UTC date interpretation** - Date bounds are UTC midnights, so a US-eastern request for `2026-08-10 → 2026-08-12` includes observations from the evening of Aug 9 local time. Behavior is unchanged and intentional; the tool description now says so. (`src/index.ts`)

## [1.14.0] - 2026-08-12

### Added
- **Configurable default location (`WEATHER_DEFAULT_LOCATION`)** - Optional server-wide fallback used when a location-based tool is called with no location at all, so clients whose users have a known home location can ask "what's the weather?" without passing coordinates every time. Accepts a saved location alias (including alternate names), a `"lat,lon"` coordinate pair, or a free-text place name (geocoded through the existing city-name cache, so it resolves at most once per process). An explicit `latitude`/`longitude`, `location_name`, or `city_name` in the call always takes precedence. Responses that used the fallback disclose it with a `**Location:** … — server default` header, and when a default is configured the tool schemas tell the model it may omit location parameters. Requested in [#46](https://github.com/weather-mcp/weather-mcp/issues/46). (`src/config/defaultLocation.ts`, `src/utils/locationResolver.ts`, `src/index.ts`)
- **CI workflow** - GitHub Actions now builds and runs the unit test suite on every push to `main` and every pull request, so PRs (including Dependabot's) get real check runs. Integration tests stay out of CI — they hit live weather APIs and are too flaky for every push. Idea adapted from the `quinnmacro/weather-mcp` fork. (`.github/workflows/ci.yml`)

### Fixed
- **Coarse US timezone fallback mis-bucketed Eastern/Central cities** - The longitude bands `guessTimezoneFromCoords` falls back to when `tz-lookup` fails split the continent evenly, putting Atlanta and Pittsburgh in Central time and Kansas City through Dallas in Mountain time. Bands retuned (`-85/-101/-115`) against known city coordinates, with a dedicated fallback test suite (tz-lookup mocked to fail). No effect on normal operation, where `tz-lookup` resolves coordinates accurately. Adapted from the `dapcook/weather-mcp` fork. (`src/utils/timezone.ts`, `tests/unit/timezone-fallback.test.ts`)

## [1.13.0] - 2026-07-17

### Added
- **`forecast_days` parameter on `get_air_quality`** - Request 1-7 days of AQI forecast (default: 5; 7 days / 168 hours is the Open-Meteo air quality model's maximum). Previously the service always fetched 5 days but the output silently showed only the first 24 hours. (`src/handlers/airQualityHandler.ts`, `src/index.ts`)
- **`forecast_days` parameter on `get_marine_conditions`** - Request 1-16 days of daily marine forecast (default: 5; 16 is the Marine API's accepted maximum, verified live 2026-07-16). The marine model typically provides ~10 days of real data — trailing days it null-pads are trimmed from the output with a note saying how many requested days had no data. Previously the handler hardcoded a 5-day fetch with no override. (`src/handlers/marineConditionsHandler.ts`, `src/services/openmeteo.ts`, `src/index.ts`)
- **`detail="full"` lists every radar animation frame on `get_weather_imagery`** - Animated radar previously always showed first/middle/last of ~13 frames with no escape hatch. `detail="full"` now renders all frames (in addition to its existing embed-images behavior), and the brevity note at lower detail levels points at it — the same disclosure contract as `get_forecast`'s hourly cap. (`src/handlers/weatherImageryHandler.ts`)
- **Forecast (nowcast) radar frames appended defensively** - When RainViewer's `radar.nowcast` feed carries frames, animated radar now appends them after the observed frames, labeled with their minute offset (e.g. "+10 min forecast"). The feed was empty on all live checks (2026-07-16), so output is unchanged until it returns — missing/empty nowcast is handled as the normal case. (`src/services/rainviewer.ts`, `src/types/imagery.ts`)
- **`detail` parameter on `get_river_conditions`, `get_wildfire_info`, and `get_lightning_activity`** - `detail="full"` lifts the display caps to a uniform 25 (river gauges 5→25, historic crests 3→25, fires 5→25, listed strikes 10→25) — capped, not unbounded: ~1,500-1,900 NWPS gauges sit within 500 km of Chicago, and listing them all would exceed client token limits several times over. The remainder note stays accurate at every level (including `full` when more than 25 exist), and lower detail levels now name the escape hatch (`use detail="full" for more`). Lightning statistics always aggregated every strike and are unchanged at all levels. (`src/handlers/riverConditionsHandler.ts`, `src/handlers/wildfireHandler.ts`, `src/handlers/lightningHandler.ts`, `src/index.ts`)
- **Per-day peak UV in the air quality forecast** - Each forecast day header now carries the day's peak UV index with the same level mapping the current-conditions UV block uses (e.g. `### Friday, Jul 17 — peak US AQI 63 (Moderate) · UV 10 (Very High)`). Days whose UV data is all-null omit the UV clause entirely rather than coercing to "UV 0 (Low)". (`src/handlers/airQualityHandler.ts`)
- **Observed rise/fall trend on every shown river gauge** - Each gauge now fetches its NWPS stageflow series and renders an inline trend on the stage line — direction, magnitude, and window (e.g. `9.16 ft  ↗ rising (+8.9 ft / 6h)`), derived from the latest real reading vs. the earliest real reading in a 6-hour lookback. Every point passes the existing -999/year-0001 sentinel guards. Stageflow fetches run nearest-first in small batches with a 30-minute cache and stop cleanly on an NWPS rate-limit rejection; a gauge whose series can't be fetched simply shows no trend. (`src/handlers/riverConditionsHandler.ts`, `src/services/noaa.ts` types)
- **Multi-point river forecast series at `detail="full"`** - Gauges whose NWPS stageflow response carries a forecast series (mostly tidal and major-river gauges — roughly 1 in 5) render it as a per-point list with local time, stage, and flood category derived from the gauge's own thresholds. Reuses the series already fetched for the trend — no extra API calls. Gauges without a usable series render nothing, not an empty section. (`src/handlers/riverConditionsHandler.ts`)
- **Wildfire results now disclose upstream truncation** - When NIFC's ArcGIS layer reports `exceededTransferLimit`, the report says *"Results may be incomplete — the fire data service truncated the response."* at every detail level — including the zero-fires branch, where truncation could hide fires entirely. Previously the flag was only logged. (`src/handlers/wildfireHandler.ts`)

### Fixed
- **Null AQI hours rendered as "AQI 0 (Good)"** - Past the air quality model's real horizon, Open-Meteo pads the hourly arrays with `null`s, which coerced to `0` in the range math and displayed as Good air quality — dangerously misleading for the exact days users would check before an event. Non-finite values are now treated as missing: trailing no-data hours are trimmed (with a note about how many requested hours the model couldn't provide), interior nulls are excluded from period ranges, and an all-null response yields a clear "no forecast data" message. (`src/handlers/airQualityHandler.ts`)
- **Marine forecast days past the model horizon would render as "0 m (Calm)"** - The same null-padding class of bug as the AQI fix, pre-empted before it could ship: with the forecast range now extendable to 16 days, null-padded days would have coerced to calm seas. Every per-day field is guarded with finite-number checks, interior no-data days render a placeholder instead of zeros, and an all-null forecast yields a clear "no forecast data" message. (`src/handlers/marineConditionsHandler.ts`)
- **`get_river_conditions` credited USGS Water Services, which it never calls** - The report footer, `docs/TOOLS.md`, and the README all listed USGS Water Services as a source of real-time streamflow data. Every river value the tool displays comes from NOAA NWPS; the USGS client methods (`getUSGSStreamflow`, `getUSGSStreamflowForSite`) have never been called by any handler. The footer now credits NWPS alone. Gauge IDs still show the USGS site number when NWPS reports one — that is an identifier NWPS supplies, not a USGS API call. (`src/handlers/riverConditionsHandler.ts`, `docs/TOOLS.md`, `README.md`)
- **River gauge rendered the NWPS "observation not current" placeholder literally** - The v1.11.1 sentinel fix guarded the forecast block but not the observed one: a gauge whose observation is stale (year-0001 validTime, sentinel values, `obs_not_current` category) rendered `Observed: Dec 31, 1, 7:03 PM` with an `OBS NOT CURRENT` category. Found live on SCTM3 (Massachusetts Bay at Scituate) once `detail="full"` widened the view to 25 gauges. Such a status now renders as "No current observations available", the same as an absent one. (`src/handlers/riverConditionsHandler.ts`)

### Changed
- **Historical hourly `limit` ceiling raised 500 → 744** - A 31-day range in hourly mode fetches 744 observations, but the display cap stopped at 500, silently dropping the tail of any hourly range past ~20.8 days. The ceiling now matches the largest hourly window (31 days × 24 h); the default stays 168. The schema also now documents that `limit` applies to hourly output only — daily-granularity output (ranges over 31 days) always shows the full range, and NOAA's own 1-500 recent-observations clamp is unchanged. (`src/config/displayThresholds.ts`, `src/index.ts`)
- **Marine tool no longer fetches 13 unused hourly variables** - `get_marine_conditions` requested a full hourly block on every forecast call, then displayed none of it (only a "N hours available" line, now removed). The request carries `current` and `daily` aggregates only — daily is the right granularity for this tool, and the response is much smaller. (`src/services/openmeteo.ts`)
- **Air quality forecast now shows the full fetched range, grouped by day** - The forecast section previously printed a single undated "Next 24 hours" block whose 6-hour buckets included hours already past and gave no hint which calendar day an evening spike belonged to. It now renders every fetched day under a dated header (e.g. `### Thursday, Jul 17 — peak US AQI 133 (Unhealthy for Sensitive Groups)`) with 6-hour period ranges inside each day, skips hours before the current observation time, and labels each period with the category of its **peak** AQI (previously the midpoint of min/max, which understated health risk in rising-pollution periods). Dates and hours are read from Open-Meteo's location-local timestamps directly, so output no longer shifts with the server's timezone. (`src/handlers/airQualityHandler.ts`)
- **Air quality forecast fetch trimmed from 24 hourly variables to 3** - The hourly forecast request carried every pollutant concentration and per-pollutant AQI sub-index, none of which the forecast display has ever read at any detail level. It now requests only `us_aqi`, `european_aqi`, and `uv_index`. Current-conditions variables are untouched — pollutant concentrations still display for the current hour. (`src/services/openmeteo.ts`)

## [1.12.0] - 2026-07-16

### Added
- **Auto-fallback from NOAA to Open-Meteo for border-adjacent locations** - The US routing boxes overrun the border (Toronto, Vancouver, and Windsor all sit inside them), so `get_current_conditions` and `get_forecast` with `source: "auto"` previously returned a hard NOAA error for those cities. When NOAA rejects an auto-routed point (its non-retryable coverage/4xx failures), both tools now fall back to Open-Meteo model data and note the switch under the heading. Transient NOAA outages still propagate as errors, and an explicit `source: "noaa"` keeps its strict error contract. (`src/handlers/currentConditionsHandler.ts`, `src/handlers/forecastHandler.ts`)
- **Global `get_current_conditions`** - The tool is no longer US-only. It now uses the same auto-select routing as `get_forecast`: US coordinates keep returning NOAA station observations (unchanged output), and international coordinates return Open-Meteo current weather — temperature, feels-like, today's range, dewpoint, humidity, wind with gusts, pressure, cloud cover, and recent precipitation. This also fixes the `current` section of `get_weather_summary`, which previously failed outside the US. (`src/handlers/currentConditionsHandler.ts`, `src/services/openmeteo.ts`)
- **`source` parameter on `get_current_conditions`** - `"auto"` (default, NOAA in the US and Open-Meteo elsewhere), `"noaa"` (US only), or `"openmeteo"` (works anywhere, including the US — useful for comparison). Same contract as `get_forecast`'s `source`. (`src/index.ts`)
- **`OpenMeteoService.getCurrentConditions()`** - New service method with a 15-minute cache TTL keyed by unit signature, so imperial and metric responses never share an entry. (`src/services/openmeteo.ts`)
- **Exported `isInUS()` geography helper** - Extracted from `forecastHandler` into `src/utils/geography.ts` with the same bounding boxes (CONUS, Alaska, Hawaii, Puerto Rico) so both tools route identically. (`src/utils/geography.ts`)

### Fixed
- **Recent-date historical weather hard-failed for international locations** - `get_historical_weather` routed any request starting within the last 7 days to NOAA regardless of location, so "yesterday's weather" for Paris, Tokyo, or Toronto returned a raw NOAA coverage error. Recent dates now route to NOAA only for US coordinates (via the shared `isInUS` helper); everywhere else uses the Open-Meteo archive, which serves data through yesterday. US-box border points NOAA rejects fall back to Open-Meteo with the same note and error contract as `get_current_conditions`/`get_forecast` — transient NOAA outages still propagate. (`src/handlers/historicalWeatherHandler.ts`)
- **Historical output mislabeled southern latitudes** - The Open-Meteo location line hardcoded `°N`, printing e.g. `-32.8647°N` for the Chilean Andes. Coordinates now render with proper hemisphere labels (`32.8647°S, 70.1714°W`). (`src/handlers/historicalWeatherHandler.ts`)
- **Metric snowfall was understated 10×** - Open-Meteo reports `snowfall` in **cm** unless `precipitation_unit=inch` is requested (its own `current_units` metadata says so), but the output labelled the raw value with the caller's precipitation unit — a real 1.4 mm snowfall rendered as "0.1 mm". Snowfall is now converted to mm for metric output in current conditions and in historical weather (hourly `snowfall` and daily `snowfall_sum`); imperial output was already correct. (`src/utils/unitFormat.ts`, `src/handlers/currentConditionsHandler.ts`, `src/handlers/historicalWeatherHandler.ts`)
- **Trace precipitation rendered an all-zero section** - Drizzle below display precision (e.g. 0.004 in) triggered a `## Recent Precipitation` section reading "0.00 in". The section and its breakout lines are now gated on a per-unit trace floor (0.005 in / 0.05 mm). (`src/config/displayThresholds.ts`)
- **International weather summaries leaked a raw NOAA error for alerts** - Every non-US `get_weather_summary` ended with `⚠️ Could not retrieve alerts data … Parameter "point" is invalid: out of bounds`. Non-US locations now get a clean "Weather alerts are currently available for US locations only." note, without the doomed NOAA round-trip. (`src/handlers/weatherSummaryHandler.ts`)

### Notes
- International current conditions are **model-interpolated values, not station observations**, and are labelled as such in the output footer. Visibility and snow depth are not included on the international path (hourly-only variables in Open-Meteo).
- Fire weather indices (`include_fire_weather`) remain US-only; international requests emit a short note instead of making a NOAA call.
- `get_alerts`, `get_river_conditions`, and `get_wildfire_info` are still US-only.

## [1.11.1] - 2026-07-13

### Added
- **Startup pre-warming of lightning monitoring for saved locations** - Blitzortung strikes are only buffered for an area once it has been subscribed, so the first `get_lightning_activity` query for a location previously reported ~zero monitoring coverage. The server now subscribes each saved location's geohashes at startup (best-effort and non-blocking) so their coverage accumulates before the first query. Disable with `WEATHER_LIGHTNING_PREWARM=false` (also skipped automatically when the lightning tool is not enabled). The limited-coverage notice now explains *why* coverage can be low on a first lookup and that historical strikes cannot be backfilled.

### Fixed
- **`city_name` and low-limit `search_location` geocoding failed for valid US places** - The geocoding client serialized query spaces as `+` instead of RFC 3986 `%20`, and Nominatim returns zero matches for such `+`-encoded queries when only one result is requested. Because the on-demand `city_name` resolver requests a single result, every `city_name` lookup (e.g. `city_name="Clare, MI"`) — and any `search_location(..., limit=1)` — failed with "No locations found" even though the place exists. Query parameters are now percent-encoded (`%20`), and the geocoding service requests a small result floor internally before slicing to the caller's limit, so single-result lookups are no longer at the fragile boundary. (`src/services/geocoding.ts`)
- **River forecast rendered NWPS placeholder sentinels literally** - `get_river_conditions` printed `-999.00 ft` / `-999.00 kcfs` and a year-0001 "Dec 31, 1" valid time for gauges whose forecast is not current. Missing-data sentinels (values `<= -900`) and implausible timestamps (year `< 2000`) are now detected: the `### Forecast` block is shown only when it carries at least one real value and a plausible time, and is otherwise suppressed. The same guard is applied to observed stage/flow. (`src/handlers/riverConditionsHandler.ts`)

## [1.11.0] - 2026-07-13

### Added
- **Universal location resolution across all weather tools** - Every location-based tool (`get_current_conditions`, `get_alerts`, `get_historical_weather`, `get_air_quality`, `get_marine_conditions`, `get_weather_imagery`, `get_lightning_activity`, `get_river_conditions`, `get_wildfire_info`) now accepts the same three location forms that `get_forecast` did: `latitude`+`longitude`, a saved `location_name`, or a free-text `city_name` (geocoded on demand). A shared `LOCATION_SCHEMA_PROPERTIES` fragment keeps the tool schemas consistent, and name-based lookups echo the resolved place and coordinates in a `**Location:**` header. This resolves the previous mismatch where saved-location guidance advertised calls the tool schemas rejected.
- **`get_weather_summary` composite tool** - Answers broad "what's the weather like?" questions in a single call by aggregating current conditions, forecast, and alerts (optionally air quality and lightning) for one location. Accepts an `include` array, `detail`, and `days`. Location is resolved once and passed to each section so there is no repeated geocoding; a section that is unavailable (e.g. US-only alerts abroad) is noted rather than failing the whole summary.
- **`detail` output control** - `get_forecast`, `get_alerts`, and `get_weather_imagery` accept `detail: "summary" | "standard" | "full"` (default `standard`) to trade completeness for token cost. Hourly forecasts are capped (24h summary / 48h standard) unless `full`; alerts include the full NWS description only at `full`; imagery returns direct URLs by default and embeds Markdown images only at `full`.

### Changed
- **Preset tiers reworked around a "summary-first" default.** The default `basic` preset (used when `ENABLED_TOOLS` is unset — what most users get) is now 6 tools led by `get_weather_summary`: `get_weather_summary`, `get_forecast`, `get_current_conditions`, `get_alerts`, `search_location`, `check_service_status`. `standard` adds history, air quality, and the four saved-location management tools (12 total). `full` adds the specialized environmental/safety tools (marine, imagery, lightning, river, wildfire) and is now the complete 17-tool set, identical to `all`. Because every tool accepts `city_name`/`location_name`, the default set answers most weather questions on its own.
- The NOAA forecast path fetches point data once and reuses `gridId`/`gridX`/`gridY` for the forecast and gridpoint calls, avoiding duplicate upstream point lookups on a cold cache.

### Fixed
- `search_location` now escapes provider-returned strings (`name`, `display_name`) before embedding them in Markdown, matching the existing escaping of the user query.

## [1.10.0] - 2026-07-13

### Added
- **Unit localization for weather output** - Temperature, wind speed, precipitation, pressure, and distance/visibility/elevation can now be rendered in imperial or metric units. Set a server-wide default with the `WEATHER_UNITS` environment variable (`imperial` | `metric`, default `imperial`), or override per request with a `units` parameter on `get_forecast`, `get_current_conditions`, and `get_historical_weather`. This closes the gap that previously forced forks to hardcode Celsius in source.
- **Per-unit overrides** - Pin individual units independently of the system, via env (`WEATHER_TEMPERATURE_UNIT`, `WEATHER_WIND_SPEED_UNIT`, `WEATHER_PRECIPITATION_UNIT`, `WEATHER_PRESSURE_UNIT`, `WEATHER_DISTANCE_UNIT`) or per-call params (`temperature_unit`, `wind_speed_unit`, `pressure_unit`, etc.). Wind supports `mph`, `kmh`, `ms`, and `kn` (knots); pressure supports `inHg` and `hPa`.
- **12h / 24h clock format** - Times (forecast headers, sunrise/sunset, observation times) honor a `WEATHER_TIME_FORMAT` env default or per-call `time_format` parameter.

### Changed
- The Open-Meteo request now asks upstream for the requested units directly (no double conversion), and the NOAA forecast path uses the NWS `units=us|si` parameter. Unit-system signatures are included in cache keys so imperial and metric responses stay distinct.
- Climate-normals output (`formatNormals`) is now unit-aware and matches the requested system.
- Minor: the climate-normals "Normal Precipitation" line now uses the `in` label (was `"`), matching the rest of the forecast output.

### Notes
- Default output is unchanged (imperial), so existing users see no difference unless they opt in.
- Domain-specialized readings keep their conventional units: fire-weather mixing height/transport wind, river gauge stage, and the marine tool's dual metric/imperial wave output are unaffected by this setting.

## [1.9.0] - 2026-07-13

### Added
- **`city_name` parameter for `get_forecast`** - Request a forecast by free-text place name (e.g. `city_name="Paris, France"` or `city_name="Bend, Oregon"`) without first saving the location or looking up coordinates. The name is geocoded on demand via the existing multi-provider geocoding service (Census/Nominatim/Open-Meteo), and the resolved place is disclosed in the output as a `**Location:**` header so an ambiguous match is transparent. Coordinates and saved `location_name` still take precedence when provided. (Inspired by the community `jablum` fork.)
- **Geocode caching** - City-name lookups are cached with an infinite TTL (a place's coordinates are static), so repeated forecasts for the same city do not re-hit the geocoding providers.

## [1.8.3] - 2026-07-13

### Fixed
- **`get_historical_weather` header date shift** - The `**Period:**` line built a `Date` from the requested `start_date`/`end_date` and rendered it with `toLocaleDateString()`, which shifted the displayed range one day earlier in server timezones behind UTC (e.g. a `2024-01-10 → 2024-01-11` request showed `1/9/2024 to 1/10/2024`). Now displays the requested ISO dates directly. Observation data was always correct; only the header was wrong.
- **`get_historical_weather` observation count** - The hourly header reported the total number of observations fetched rather than the number actually shown (e.g. `Number of observations: 48` when `limit: 3` returned 3 rows). Now shows the displayed count with the available total for context (`3 (of 48 available)`).

## [1.8.2] - 2026-07-07

Documentation and packaging release — no functional changes to the server or tools.

### Changed
- **README overhaul** - Restructured for prospective users: install one-liner and value proposition up front, honest "Why this server?" positioning, compact 16-tool table, and data source credits. The full tool reference moved to the new [docs/TOOLS.md](./docs/TOOLS.md)
- **Package metadata** - npm and MCP registry descriptions/keywords now reflect all 16 tools and the no-API-key design; added a social preview image for GitHub link sharing
- **Publishing pipeline** - npm publishing now runs automatically on version tags via GitHub Actions with Trusted Publishing (OIDC); release prep script keeps versions, changelog, test counts, and tool counts in sync across all docs

### Fixed
- **Stale imagery docs** - Tool reference incorrectly said satellite imagery was "not yet implemented"; it has been available since v1.8.0 (GOES GeoColor via NASA GIBS, Western Hemisphere)

## [1.8.1] - 2026-07-06

### Changed
- **Dependencies** - Integrated Dependabot updates (PRs #33–#34)
  - `mqtt` 5.15.1 → 5.15.2 (fixes: don't overwrite explicit TLS SNI servername; support relative WebSocket URLs)
  - `@types/node` 26.0.0 → 26.1.0 (dev)
  - `@vitest/coverage-v8` / `vitest` 4.1.9 → 4.1.10 (dev)
  - `tsx` 4.22.4 → 4.23.0 (dev)

### Fixed
- **MCP Registry sync** - `server.json` version had fallen behind (stuck at 1.6.1 while npm was at 1.8.0); now synced with `package.json` as part of the release process

## [1.8.0] - 2026-06-22

### Added
- **Satellite imagery** - `get_weather_imagery type="satellite"` is now implemented (was a "not yet implemented" stub) using NOAA GOES-East/West ABI GeoColor via NASA GIBS (Western Hemisphere coverage, day+night). Returns the latest snapshot.
- **Accurate global timezones** - `guessTimezoneFromCoords` now uses `tz-lookup` for precise coordinate→IANA resolution worldwide (including no-DST zones like Arizona and sub-regional US zones), replacing the US-only longitude heuristic. Improves time formatting for international users.
- **NCEI Climate Normals** - Implemented official NOAA 1991–2020 climate normals retrieval for US locations (previously a placeholder that always fell back to Open-Meteo)
  - Finds the nearest NCEI station with daily normals via a bounding-box `/stations` query (sorted by distance, expands once if empty)
  - Reads daily high/low temperature normals (`DLY-TMAX-NORMAL`/`DLY-TMIN-NORMAL`, °F) and monthly precipitation (`MLY-PRCP-NORMAL`) averaged to a daily value
  - Handles Feb 29 (reference year is non-leap), missing-value sentinels, rate limits, and auth errors; caches results indefinitely
  - Requires a free `NCEI_API_TOKEN`; gracefully falls back to Open-Meteo when unavailable or outside US coverage
  - Used by `get_forecast` and `get_current_conditions` for US climate context

### Changed
- **`get_weather_imagery`** - Removed the unused `layers` parameter (it was validated but had no effect; RainViewer no longer supports overlay layers).

### Removed
- Reliance on RainViewer for satellite imagery (RainViewer discontinued satellite IR and most color schemes in Jan 2026; documented in `docs/development/DATA_SOURCE_BLOCKERS.md`).

## [1.7.1] - 2026-06-21

### Fixed
- **River Conditions (NWPS API)** - Repaired the river gauge integration after upstream NWPS API changes broke `get_river_conditions`
  - The NWPS `/gauges` endpoint stopped honoring the `west/south/east/north` bounding-box parameters, so every query silently downloaded the entire ~13MB gauge catalog (~12,700 gauges), causing request timeouts and retries
  - Now queries with `bbox.{xmin,ymin,xmax,ymax}` plus the required `srid=EPSG_4326`; river gauge lookups return in under a second again
  - Updated response parsing to unwrap the `{ "gauges": [...] }` envelope (previously expected a bare array)
  - Updated the `NWPSGauge` type for the current schema: `state`/`wfo`/`rfc` are now `{ abbreviation, name }` objects, and `flood`/`inService`/`county`/`timeZone`/`usgsId` are optional (only returned by the per-gauge detail endpoint)
  - Handle underscore-delimited flood categories (`no_flooding`, `not_defined`) in display output

### Changed
- **Dependencies** - Integrated Dependabot updates (PRs #18–#22)
  - `@modelcontextprotocol/sdk` 1.21.x → 1.29.0
  - `axios` 1.13.x → 1.18.0
  - `dotenv` 17.2.x → 17.4.2
  - `mqtt` 5.15.0 → 5.15.1
  - `typescript` 5.9.3 → 6.0.3 (dev)
  - `@types/node` 24.10.0 → 25.9.3 (dev)
  - Development dependency group updates (Babel, esbuild)

## [1.7.0] - 2025-11-16

### Added
- **Saved Locations** - Save frequently used locations with simple aliases (e.g., "home", "work", "cabin") and reference them by name instead of coordinates
  - `save_location` - Save a location with an alias, optional activities, and geocoding by name
  - `list_saved_locations` - View all saved locations
  - `get_saved_location` - Get details for a saved location
  - `remove_saved_location` - Delete a saved location
  - Optional per-location `activities` (e.g., boating, fishing, hiking) for contextually relevant weather
  - Smart updates: change a saved location's name/activities without re-specifying coordinates
  - Locations persist to `~/.weather-mcp/locations.json`
- **Location names in tools** - `get_forecast` accepts a `location_name` parameter to use a saved location instead of latitude/longitude

### Changed
- **Geocoding** - Switched location search to Nominatim/OpenStreetMap for better small-town coverage

## [1.6.1] - 2025-11-10

### Fixed

#### Security Fixes
- **Blitzortung MQTT Security** - Added TLS warnings and security guidance for lightning feed
  - Added runtime warning when using plaintext MQTT connections
  - Enhanced documentation about security implications
  - Recommended mitigations for production deployments (TLS proxy, trusted networks)
  - Environment variable `BLITZORTUNG_MQTT_URL` for TLS-enabled brokers
- **Coordinate Privacy** - Implemented coordinate redaction in logging to protect user privacy
  - Added `redactCoordinatesForLogging()` utility that rounds coordinates to ~1.1km precision (2 decimal places)
  - Updated all handlers to use redacted coordinates in logs (lightning, marine, imagery)
  - Environment variable `LOG_PII=true` to enable full precision logging (not recommended for production)
  - Complies with GDPR/CPRA data minimization requirements
- **Markdown Injection Prevention** - Fixed vulnerability in location search results
  - Added `escapeMarkdown()` function to sanitize user input
  - Prevents injection of malicious Markdown (links, images, scripts)
  - Normalizes whitespace to prevent structure injection

#### Performance & Reliability Fixes
- **River Conditions Performance** - Implemented bounding box queries to avoid downloading entire gauge catalog
  - Added `getNWPSGaugesInBoundingBox()` method with server-side filtering
  - Calculates efficient bounding box based on search radius and latitude
  - Falls back to client-side filtering if API doesn't support bbox queries
  - Reduces bandwidth and latency by orders of magnitude for location-specific queries
- **Cached Data Mutation** - Fixed forecast handler mutating cached NOAA data
  - Changed `getMaxProbabilityFromSeries()` to work on local copies
  - Prevents severe weather calculations from affecting other formatters using same cached object
  - Eliminates intermittent "missing probability" bugs
- **Blitzortung Subscription Management** - Implemented LRU-based subscription cleanup
  - Changed subscription tracking from Set to Map with timestamps
  - Added automatic eviction when exceeding 50 concurrent subscriptions
  - Added stale subscription pruning (1-hour inactivity threshold, checked every 15 min)
  - Prevents unbounded memory and CPU growth from subscription accumulation
- **RainViewer Polar Coordinate Handling** - Fixed tile generation for extreme latitudes
  - Added Web Mercator latitude clamping (±85.05112878°) to prevent NaN coordinates
  - Prevents division by zero in tile calculations at polar regions
  - Logs warning when clamping occurs
- **Timezone Fallback** - Changed international timezone fallback from server timezone to UTC
  - Provides predictable, unambiguous timestamps for all users
  - Eliminates misleading timestamps for international queries (e.g., Sydney users seeing Chicago times)
  - US timezone heuristic unchanged (America/New_York, Chicago, Denver, Los_Angeles)

### Added
- **Comprehensive Test Coverage** - Added 28 unit tests for v1.6.1 fixes
  - Coordinate redaction privacy tests
  - Markdown injection prevention tests
  - RainViewer polar coordinate clamping tests
  - Timezone fallback behavior tests
  - Cache immutability tests
  - NWPS bounding box calculation tests

### Changed
- **Dependencies** - Updated to latest versions (integrated Dependabot PRs #5, #6)
  - `@modelcontextprotocol/sdk` 1.21.0 → 1.21.1
  - `vitest` 4.0.7 → 4.0.8
  - `@vitest/coverage-v8` 4.0.7 → 4.0.8

## [1.6.0] - 2025-11-09

### Added

#### Safety & Hazards - River Monitoring and Wildfire Tracking
- **NEW: `get_river_conditions` Tool** - Monitor river levels and flood status for safety and recreation
  - **Current Water Levels** from nearest NOAA and USGS gauges
    - Automatic gauge discovery within customizable radius (default: 50km)
    - Distance calculation to each gauge using Haversine formula
    - River and location names for context
  - **Flood Stage Information** - Critical safety data
    - Action, minor, moderate, and major flood thresholds
    - Current flood status with color-coded warnings
    - Forecast conditions when available
  - **Streamflow Data** from USGS Water Services
    - Real-time discharge in cubic feet per second (CFS)
    - Flow rate trends and comparisons
  - **Historical Context**
    - Historic flood crests when available
    - Recent crest data for context
  - **Safety Assessment** for recreational activities
    - Boating and kayaking safety guidance
    - Flood warnings and evacuation context
  - **US Coverage** via NOAA NWPS and USGS APIs
  - **1-Hour Cache** for gauge data
  - **User Queries**:
    - "What are the river conditions near me?"
    - "Is the river flooding?"
    - "Safe to kayak on the river today?"
    - "Check Mississippi River levels"

- **NEW: `get_wildfire_info` Tool** - Monitor active wildfires and fire perimeters for safety planning
  - **Active Fire Detection** from NIFC WFIGS
    - Wildfire locations and prescribed burns
    - Automatic filtering within customizable radius (default: 100km)
    - Distance-based sorting (nearest fires first)
  - **Fire Attributes**:
    - Fire size in acres and hectares
    - Containment percentage with visual progress bar
    - Discovery date and days active
    - Fire type classification (Wildfire vs Prescribed Fire)
    - Location details (state, county, city)
    - Coordinates of fire origin
  - **4-Level Safety Assessment** - Proximity-based warnings
    - **EXTREME DANGER** (<5km): Evacuate immediately if advised
    - **HIGH ALERT** (5-25km): Prepare for possible evacuation
    - **CAUTION** (25-50km): Monitor conditions, air quality impacts
    - **AWARENESS** (>50km): Stay informed about fire progression
  - **Comprehensive Fire Details** - Up to 5 nearest fires displayed
    - Detailed statistics for each fire
    - Visual containment indicators
    - State/county/city location information
  - **Safety Recommendations** based on distance to nearest wildfire
  - **30-Minute Cache** for fire data (updates frequently)
  - **Data Source**: NIFC WFIGS (Wildland Fire Interagency Geospatial Services)
  - **User Queries**:
    - "Are there wildfires near Los Angeles?"
    - "Check for active fires in Colorado"
    - "How close is the nearest wildfire?"
    - "Show me fire containment status"

### Technical Changes
- **New Type Definitions**:
  - Extended `src/types/noaa.ts` with NWPS river gauge types
    - `NWPSGauge`, `GaugeStatus`, `FloodCategories`
    - `HistoricCrest`, `USGSIVResponse`, `USGSSite`
  - Created `src/types/wildfire.ts` for NIFC ArcGIS data
    - `FirePerimeterAttributes`, `FirePerimeterFeature`
    - `NIFCQueryResponse`, `WildfireInfo`

- **New Service Clients**:
  - Enhanced `src/services/noaa.ts` with NWPS and USGS clients
    - `nwpsClient`: NOAA National Water Prediction Service
    - `usgsClient`: USGS Water Services API
    - `getNWPSGauge()`: Fetch individual gauge data
    - `getAllNWPSGauges()`: Fetch all available gauges
    - `getUSGSStreamflow()`: Real-time streamflow by bounding box
  - Created `src/services/nifc.ts` - NIFC ArcGIS REST API client
    - `queryFirePerimeters()`: Bounding box fire queries
    - `checkServiceStatus()`: NIFC service health check
    - ArcGIS Feature Server integration
    - 30-minute cache for fire perimeter data

- **New Utility**:
  - Created `src/utils/distance.ts`
    - `calculateDistance()`: Haversine formula for lat/lon distances
    - Used by both river and wildfire tools for proximity filtering

- **New Handlers**:
  - `src/handlers/riverConditionsHandler.ts`
    - Validates coordinates and radius parameters
    - Fetches all NWPS gauges and filters by distance
    - Queries USGS for streamflow data
    - Formats comprehensive river condition reports
  - `src/handlers/wildfireHandler.ts`
    - Converts center point + radius to bounding box
    - Queries NIFC for fire perimeters
    - Filters by actual distance and sorts by proximity
    - Provides 4-level safety assessment
    - Distinguishes wildfires from prescribed burns

- **Tool Configuration Updates**:
  - Added `get_river_conditions` and `get_wildfire_info` to `ToolName` type
  - Both tools added to 'all' preset (now 12 tools total)
  - New aliases: 'river', 'rivers', 'flood', 'streamflow', 'wildfire', 'wildfires', 'fire', 'fires', 'smoke'
  - Basic preset unchanged (5 tools) - minimal impact on typical users

- **Caching Strategy**:
  - River conditions: 1-hour TTL (gauge data updates frequently)
  - Wildfire information: 30-minute TTL (fire data changes rapidly)

### Testing
- **NEW**: `tests/integration/safety-hazards.test.ts` (17 comprehensive tests)
  - River Conditions: 7 tests covering gauge queries, validation, error handling
    - St. Louis, MO (Mississippi River) gauge discovery
    - Houston, TX multi-river area testing
    - Nevada desert (no gauges) edge case
    - Radius parameter validation and clamping
    - Coordinate validation
  - Wildfire Information: 10 tests covering fire detection, safety assessment, validation
    - Los Angeles (high fire risk area) wildfire queries
    - Denver, CO fire detection
    - Boston (low fire risk) edge case
    - Radius parameter validation and clamping
    - Coordinate validation
    - Safety assessment verification
  - NIFC service health checks

### Documentation
- Updated README.md with v1.6.0 features
  - Added tools 11 and 12 to Available Tools section
  - Updated Features section with river and wildfire monitoring
  - Added cache strategy for new tools
- Updated ROADMAP.md
  - Marked v1.6.0 as COMPLETE
  - Updated tool inventory and cumulative totals

### Implementation Notes
- **NOAA NWPS API**: Temporarily unavailable during initial testing (service downtime)
  - Error handling confirmed working correctly
  - Graceful degradation with user-friendly messages
  - Tests will be re-run when API is back online
- **NIFC WFIGS API**: Operational and tested successfully
  - Detected real "La Plata" wildfire in Colorado during testing
  - 133 acres, 92% contained, discovered August 17, 2025

## [1.5.0] - 2025-11-09

### Added

#### Weather Visualization & Lightning Safety - Visual Analysis and Real-Time Strike Monitoring
- **NEW: `get_weather_imagery` Tool** - Access weather radar and precipitation maps
  - **Precipitation Radar** from RainViewer API (free, global coverage)
    - Static radar images showing current precipitation
    - Animated radar loops (up to 2 hours of history)
    - Tile URLs for efficient rendering
    - Automatic coordinate-to-tile calculation
    - Timestamp metadata for each frame
  - **Global Coverage** - Works anywhere in the world
  - **15-Minute Cache** for radar data to reduce API load
  - **Graceful Degradation** when imagery unavailable
  - **Future-Ready**: Satellite imagery deferred to future release
  - **User Queries**:
    - "Show me the current radar"
    - "Is there precipitation nearby on radar?"
    - "Show animated radar for the last hour"

- **NEW: `get_lightning_activity` Tool** - Real-time lightning strike detection and safety assessment
  - **Real-Time Strike Detection** from Blitzortung.org (free, no API key required)
    - Lightning strikes within customizable radius (default: 100km)
    - Time window for historical strikes (default: 60 minutes)
    - Distance calculation using Haversine formula
    - Strike polarity (cloud-to-ground vs intra-cloud)
    - Strike amplitude in kiloamperes (kA)
  - **4-Level Safety Assessment** - Critical for outdoor safety
    - **Safe** (>50km): No immediate lightning threat
    - **Elevated** (16-50km): Monitor conditions, plan indoor access
    - **High** (8-16km): Seek shelter immediately
    - **Extreme** (<8km): Active thunderstorm, dangerous conditions
  - **Comprehensive Statistics**:
    - Total strikes and strike density (per sq km)
    - Strikes per minute rate
    - Nearest strike distance
    - Average distance of all strikes
    - Cloud-to-ground vs intra-cloud classification
  - **Safety Recommendations** - Context-aware guidance based on proximity
  - **Geographic Region Detection** - Optimizes API endpoints for best coverage
  - **5-Minute Cache** for strike data
  - **Graceful Degradation** - Returns empty array if API unavailable
  - **User Queries**:
    - "Are there lightning strikes nearby?"
    - "How close is the lightning?"
    - "Is it safe to be outside?" (lightning risk assessment)
    - "Show recent lightning activity"

### Technical Changes
- **New Type Definitions**:
  - `src/types/imagery.ts` - Weather imagery types
    - `ImageryType`: 'radar' | 'satellite' | 'precipitation'
    - `WeatherImageryParams`, `WeatherImageryResponse`
    - `ImageFrame`, `RainViewerResponse`
  - `src/types/lightning.ts` - Lightning strike types
    - `LightningSafetyLevel`: 'safe' | 'elevated' | 'high' | 'extreme'
    - `LightningStrike`, `LightningStatistics`, `LightningSafety`
    - `LightningActivityResponse`

- **New Service Clients**:
  - `src/services/rainviewer.ts` - RainViewer API client
    - `getRadarData()`: Fetch available radar timestamps
    - `getPrecipitationRadar()`: Get radar imagery for location
    - `buildCoordinateTileUrl()`: Calculate tile URLs from coordinates
    - Tile coordinate conversion (lat/lon to tile x/y/z)
  - `src/services/blitzortung.ts` - Blitzortung.org API client
    - `getLightningStrikes()`: Fetch recent strikes in radius
    - `calculateDistance()`: Haversine distance calculation
    - `parseStrikes()`: Parse and filter strike data
    - `determineRegion()`: Geographic region detection
    - `generateMockData()`: Development/fallback data

- **New Handlers**:
  - `src/handlers/weatherImageryHandler.ts`
    - `getWeatherImagery()`: Validates and processes imagery requests
    - `formatWeatherImageryResponse()`: Formats imagery data for MCP response
    - Validation for imagery type, animated flag, coordinates
  - `src/handlers/lightningHandler.ts`
    - `getLightningActivity()`: Processes lightning activity requests
    - `assessSafety()`: Calculates safety level from strike distances
    - `calculateStatistics()`: Computes comprehensive strike statistics
    - `formatLightningActivityResponse()`: Formats for MCP response

- **Tool Configuration Updates**:
  - Added `get_weather_imagery` and `get_lightning_activity` to `ToolName` type
  - Both tools added to 'all' preset (now 10 tools total)
  - New aliases: 'imagery', 'radar', 'satellite', 'lightning', 'strikes', 'thunderstorm'
  - Basic preset unchanged (5 tools) - minimal impact on typical users

- **Error Handling**:
  - Extended `ApiError` service types to include 'RainViewer'
  - Updated help link logic for RainViewer service

### Testing
- **15 new integration tests** added (764 total):
  - Weather imagery tests (7 tests) - `tests/integration/visualization-lightning.test.ts`
    - Precipitation radar retrieval (New York, London, Tokyo)
    - Animated vs static radar
    - Radar type alias handling
    - Validation (invalid type, coordinates, satellite not implemented)
  - Lightning activity tests (8 tests) - `tests/integration/visualization-lightning.test.ts`
    - Lightning detection (Miami, New York, London, Tokyo, Sydney, Austin)
    - Default and custom search parameters
    - Safety assessment and statistics calculation
    - Strike details validation
    - Validation (invalid radius, time window, coordinates)
- **Updated unit tests**:
  - Tool configuration tests updated for 10 tools (was 8)
  - All 764 tests passing with 100% pass rate

### Documentation
- Updated ROADMAP.md to mark v1.5.0 as complete
- Updated FUTURE_ENHANCEMENTS.md:
  - Section 8.1 (Real-Time Lightning Data) marked as implemented
  - Section 12.1 (Radar & Satellite Image URLs) marked as partially implemented
- Tool inventory now shows 10 total tools

### Configuration Impact
With v1.4.0 tool configuration system, users have full control:
- **Typical user**: `ENABLED_TOOLS=basic` (5 tools, no change)
- **Power user**: `ENABLED_TOOLS=all` (all 10 tools including imagery and lightning)
- **Lightning safety focus**: `ENABLED_TOOLS=basic,+lightning`
- **Visual analysis**: `ENABLED_TOOLS=standard,+imagery,+lightning`
- **Weather enthusiast**: `ENABLED_TOOLS=full,+imagery,+lightning`

### Benefits
- ✅ **Weather Visualization**: Visual confirmation of precipitation via radar imagery
- ✅ **Lightning Safety**: Critical real-time safety information for outdoor activities
- ✅ **Global Coverage**: Both tools work worldwide
- ✅ **Free APIs**: No API keys or costs required (RainViewer, Blitzortung.org)
- ✅ **Safety-Critical**: 4-level assessment helps users make informed decisions
- ✅ **Minimal Overhead**: Both tools only in 'all' preset, doesn't affect basic users
- ✅ **Zero Breaking Changes**: Existing configurations continue to work

### Use Cases
- **Outdoor Safety**: Check for nearby lightning before outdoor activities
- **Weather Analysis**: Visual confirmation of approaching precipitation
- **Emergency Planning**: Real-time lightning threat assessment
- **Education**: Understand storm structure through radar and strike patterns
- **Recreation**: Boaters, hikers, golfers can check safety conditions

**Token Overhead**: ~400 tokens added (total: ~1,400 with all tools, ~600 with basic preset)

## [1.4.0] - 2025-11-08

### Added

#### Tool Configuration System - Reduce Context Overhead & Customize Functionality
- **NEW: Configurable Tool Loading** - Control which MCP tools are exposed via `ENABLED_TOOLS` environment variable
  - **4 Presets** for easy configuration:
    - `basic` (default): Essential 5 tools - forecast, current_conditions, alerts, search_location, check_service_status
    - `standard`: Basic + historical_weather (6 tools)
    - `full`: Standard + air_quality (7 tools)
    - `all`: All 8 tools including marine_conditions
  - **Flexible Syntax** for fine-grained control:
    - Use presets: `ENABLED_TOOLS=full`
    - Select specific tools: `ENABLED_TOOLS=forecast,current,alerts`
    - Add to presets: `ENABLED_TOOLS=basic,+historical,+air_quality`
    - Remove from presets: `ENABLED_TOOLS=all,-marine`
    - Complex combinations: `ENABLED_TOOLS=standard,+air_quality,-alerts`
  - **Tool Aliases** - Short names for convenience:
    - `forecast`, `current`, `conditions`, `alerts`, `warnings`
    - `historical`, `history`, `status`, `location`, `search`
    - `air_quality`, `aqi`, `marine`, `ocean`, `waves`
  - **Smart Defaults**: Only `basic` tools enabled by default (5 of 8 tools)
  - **Runtime Validation**: Prevents disabled tools from being called
  - **Startup Logging**: Shows which tools are enabled on server start

### Technical Changes
- New configuration module: `src/config/tools.ts`
  - `ToolConfig` class with singleton pattern
  - `parseEnabledTools()`: Parses complex configuration syntax
  - `resolveToolName()`: Handles tool aliases and full names
  - `isEnabled()`: Check if specific tool is enabled
  - `getEnabledTools()`: Get list of all enabled tools
- Updated `src/index.ts`:
  - Tool definitions moved to `TOOL_DEFINITIONS` constant
  - `ListToolsRequestSchema` handler filters by enabled tools
  - `CallToolRequestSchema` handler validates tool is enabled before execution
  - Enhanced startup logging with enabled tool count and list
- Environment variable: `ENABLED_TOOLS` (optional, defaults to `basic`)

### Testing
- **27 new unit tests** added (749 total, 100% pass rate):
  - Tool configuration tests: 27 tests (`tests/unit/tool-config.test.ts`)
    - Preset parsing (basic, standard, full, all)
    - Individual tool selection
    - Addition syntax (+tool)
    - Removal syntax (-tool)
    - Combination syntax (presets + additions + removals)
    - Alias resolution
    - Edge cases (whitespace, invalid names, duplicates, case insensitivity)
    - Static method tests (preset/alias definitions)

### Documentation
- Updated README.md with "Tool Selection" configuration section
- Updated .env.example with comprehensive tool configuration examples
- All configuration examples and benefits documented

### Benefits
- ✅ **Reduced Context Overhead**: Load only needed tools (basic = 5 tools vs all = 8 tools)
- ✅ **Better Security**: Only expose necessary functionality
- ✅ **Easy Customization**: Mix and match with flexible syntax
- ✅ **Backwards Compatible**: Defaults to `basic` preset if not configured
- ✅ **Zero Breaking Changes**: Existing deployments continue to work
- ✅ **Minimal Token Impact**: Tool filtering happens at registration, not per-request

### Use Cases
- **Typical Weather User**: `ENABLED_TOOLS=basic` (5 tools, minimal overhead)
- **Power User**: `ENABLED_TOOLS=all` (all 8 tools, maximum functionality)
- **Specific Needs**: `ENABLED_TOOLS=forecast,current,air_quality` (custom selection)
- **Air Quality Focus**: `ENABLED_TOOLS=basic,+air_quality` (core + AQI monitoring)
- **No Marine Data**: `ENABLED_TOOLS=all,-marine` (everything except ocean conditions)

## [1.3.0] - 2025-11-07

### Enhanced

#### Version Management & User Updates - Keep Users on Latest Version
- **NEW: Version Information in Status Check** - `check_service_status` tool now displays version info
  - Shows installed version number
  - Links to latest release on GitHub
  - Links to CHANGELOG and upgrade instructions
  - Recommends `@latest` tag for automatic updates
  - Helps users discover when they're running outdated versions
- **NEW: Startup Version Logging** - Server logs version info on startup
  - Displays installed version in structured logs
  - Includes links to latest release and upgrade instructions
  - Provides tip for automatic updates via `npx @latest`
  - Visible in MCP client logs for awareness
- **Updated Installation Instructions** - README now recommends `@latest` tag
  - All npx examples updated to use `@dangahagan/weather-mcp@latest`
  - Ensures new users automatically get latest version on each run
  - Reduces version drift across user base
  - Addresses issue where several hundred users may be on older versions

### Documentation
- Updated README.md with `@latest` in all npx installation examples
- Enhanced "Upgrading to Latest Version" section with clearer instructions
- Updated "Quick Start: Claude Code" section with recommended configuration
- Clarified npx caching behavior and upgrade workflow

### Benefits
- **Automatic Updates**: Users with `@latest` config stay current automatically
- **Version Visibility**: Users can easily check their version via status tool
- **Reduced Support**: Fewer issues from outdated versions
- **Better UX**: Users discover new features and bug fixes faster

**Migration Note**: Existing users should update their MCP configuration to use `@latest`:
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

## [1.2.1] - 2025-11-07

### Enhanced

#### Fire Weather Intelligence - Contextual Messaging
- **Intelligent Fire Weather Explanations** - Smart contextual messages when fire weather indices unavailable
  - **NEW: `getFireWeatherContext()`** utility - Provides region, season, and weather-aware explanations
  - **Geographic Detection**: Identifies Western US, California, Southern states, Eastern US regions
  - **Seasonal Awareness**: Differentiates winter vs. fire season with appropriate messaging
  - **Humidity-Based Context**: Recognizes high humidity conditions that suppress fire risk
  - **User Education**: Explains when and why fire danger indices are calculated
  - **Improved UX**: Replaces confusing empty fields with clear, helpful information
  - **Atmospheric Monitoring Section**: Always displays mixing height and transport wind data
  - **Zero Breaking Changes**: All existing functionality preserved

### Technical Changes
- New utility function: `getFireWeatherContext()` in `src/utils/fireWeather.ts`
  - Detects geographic region from coordinates
  - Determines current season and date context
  - Analyzes weather conditions (humidity, temperature)
  - Generates tailored explanatory messages
- Updated `currentConditionsHandler.ts`: Enhanced fire weather display logic with contextual messaging
- Improved test organization: Moved test scripts from root to `tests/` directory

### Testing
- **29 new unit tests** added (722 total, 100% pass rate):
  - Fire weather context detection: 29 tests (`tests/unit/fireWeatherContext.test.ts`)
    - Geographic region detection (Western US, California, Southern, Eastern)
    - Seasonal context (winter, fire season, shoulder months)
    - Humidity-based messaging
    - Temperature-based context
    - Edge cases and boundary conditions

### Documentation
- Enhanced user experience with contextual fire weather explanations
- Improved inline code documentation for fire weather utilities

## [1.2.0] - 2025-11-07

### Enhanced

#### Climate Normals - Historical Context for Weather
- **NEW: Climate Normals Support** - Compare current and forecasted weather to 30-year averages (1991-2020)
  - **Optional Parameter**: `include_normals=true` for `get_current_conditions` and `get_forecast`
  - **Hybrid Data Strategy**:
    - **Primary**: Open-Meteo computed normals (global, zero setup, completely free)
    - **Optional**: NOAA NCEI official normals (US only, requires free API token)
    - Automatically selects best source: tries NCEI first for US locations with token, falls back to Open-Meteo
  - **Displays**:
    - Normal high/low temperatures for the date
    - Normal precipitation amount
    - **Departure from normal**: "+8°F warmer than normal" or "-5°F cooler than normal"
    - Helps answer "Is this weather unusual?"
  - **Data Source**:
    - Open-Meteo: Computed from 30 years (1991-2020) of ERA5 reanalysis data
    - NCEI: Official NOAA climate normals (requires `NCEI_API_TOKEN` env variable)
  - **Caching**: Normals cached indefinitely (static historical data)
  - **No Token Required**: Default implementation uses completely free Open-Meteo API

#### Snow and Ice Data - Winter Weather Tracking
- **Enhanced Winter Weather Display** - Automatic snow/ice data extraction and formatting
  - **Snow Depth**: Current snow on ground (inches)
  - **Snowfall Forecast**: Expected accumulation over forecast period
  - **Ice Accumulation**: Freezing rain accumulation forecast
  - **Smart Display**: Only shows when winter weather is present
  - **Unit Conversion**: Automatically converts from metric (mm/cm) to US units (inches)
  - **Integration**:
    - Current conditions: Shows current snow depth
    - Forecasts: Shows expected snowfall and ice for forecast period
  - **Data Source**: NOAA gridpoint data and observations

#### Timezone-Aware Time Display - Local Time Context
- **Enhanced Time Formatting** - All timestamps now display in local timezone
  - **Automatic Detection**: Uses timezone from NOAA station data or geographic coordinates
  - **Formatted Display**: "Nov 7, 2025, 2:30 PM EST" instead of ISO 8601
  - **Applied To**:
    - Current conditions observation time
    - Forecast update times
    - Weather alert effective/expiration times
    - Marine conditions observation time
    - Forecast period headers (hourly forecasts)
  - **Timezone Support**:
    - IANA timezone identifiers (e.g., "America/New_York")
    - Automatic DST handling
    - Fallback to geographic guess if API timezone unavailable
  - **Format Styles**: Short, medium, long, and full format options

### Technical Changes

#### Climate Normals Infrastructure
- New services:
  - `src/services/ncei.ts`: NCEI Climate Data Online (CDO) API client (placeholder for future full implementation)
  - `src/config/api.ts`: Optional NCEI API token configuration
- New utilities (`src/utils/normals.ts`):
  - `computeNormalsFrom30YearData()`: Computes 30-year averages from historical data
  - `getClimateNormals()`: Hybrid selection logic (NCEI → Open-Meteo fallback)
  - `formatNormals()`: Markdown formatting with departure calculations
  - `calculateDeparture()`: Computes +/- from normal
  - `isLocationInUS()`: Geographic detection for NCEI eligibility
  - `getNormalsCacheKey()`: Cache key generation
- Enhanced Open-Meteo service:
  - `getClimateNormals()`: Fetches 30 years of historical data (1991-2020)
  - Optimized to fetch only target month ±1 (75% data reduction)
  - Returns computed ClimateNormals object
- Updated error types: Added 'NCEI' to service union in all error classes
- Handler updates:
  - `currentConditionsHandler`: Added `include_normals` parameter and display logic
  - `forecastHandler`: Added `include_normals` parameter (daily forecasts only)

#### Snow/Ice Utilities
- Comprehensive snow utilities (`src/utils/snow.ts`):
  - `extractSnowDepth()`: Extract current snow on ground from observations
  - `extractSnowfallForecast()`: Aggregate snowfall from gridpoint forecasts
  - `extractIceAccumulation()`: Aggregate ice accumulation from gridpoint forecasts
  - `formatSnowData()`: Markdown formatting for winter weather section
  - `hasWinterWeather()`: Check if any winter weather data present
- Unit conversion: Automatic mm/cm → inches
- Time filtering: Extract data for specific forecast periods
- Threshold handling: Skip trace amounts (< 0.1" snow, < 0.05" ice)

#### Timezone Infrastructure
- Comprehensive timezone utilities (`src/utils/timezone.ts`):
  - `formatInTimezone()`: Format ISO datetime in specific timezone (4 styles)
  - `formatDateInTimezone()`: Date-only formatting
  - `formatTimeInTimezone()`: Time-only formatting with abbreviation
  - `getTimezoneAbbreviation()`: Get timezone abbreviation (EST/EDT/PST/etc.)
  - `guessTimezoneFromCoords()`: Geographic fallback for missing timezone data
  - `formatTimeRangeInTimezone()`: Format time ranges with timezone context
  - `isValidTimezone()`: Validate IANA timezone identifiers
- Uses Luxon library for robust timezone handling
- Fallback chain: NOAA station timezone → geographic guess → system timezone → UTC

### Testing
- **340 new unit tests** added (693 total, 100% pass rate):
  - Climate normals utilities: 31 tests (`tests/unit/normals.test.ts`)
    - 30-year average computation
    - Cache key generation
    - Departure calculation
    - Formatting with/without current temps
    - Date component extraction
    - US location detection
  - Snow/ice utilities: 29 tests (`tests/unit/snow.test.ts`)
    - Snow depth extraction (multiple units)
    - Snowfall forecast aggregation
    - Ice accumulation tracking
    - Time-based filtering
    - Formatting and display logic
  - Timezone utilities: 33 tests (`tests/unit/timezone.test.ts`)
    - Multi-format datetime display
    - Timezone abbreviation handling
    - Geographic coordinate guessing
    - Time range formatting
    - IANA timezone validation
  - **Fire weather utilities: 92 tests** (`tests/unit/fireWeather.test.ts`) - **SAFETY-CRITICAL**
    - Haines Index categorization (all thresholds validated)
    - Grassland fire danger levels
    - Red Flag Warning threat assessment
    - Fire weather data extraction
    - Mixing height dispersion context
    - Transport wind interpretation
  - **Air quality utilities: 114 tests** (`tests/unit/airQuality.test.ts`) - **HEALTH-CRITICAL**
    - US EPA AQI categorization (all 6 categories, exact thresholds)
    - European EAQI categorization (all 6 categories)
    - UV Index categorization (WHO standards)
    - Pollutant information (7 pollutants)
    - Concentration formatting with precision
    - Geographic AQI selection (US territories)
  - **NCEI service: 41 tests** (`tests/unit/ncei.test.ts`)
    - Service initialization and configuration
    - Token validation and availability
    - Error handling interceptor
    - Climate normals placeholder implementation
- All existing 353 tests continue to pass
- Comprehensive edge case coverage including safety/health-critical calculations

### Documentation
- Updated `CLAUDE.md` with implementation patterns
- Created `docs/development/CLIMATE_NORMALS_PLAN.md` - comprehensive planning document
- Updated README.md with new feature descriptions
- Updated ROADMAP.md - moved Tier 1 items to completed

### Benefits
- ✅ **Climate Context**: Users can assess if weather is unusual for the date
- ✅ **Winter Awareness**: Automatic snow/ice alerts in forecasts and conditions
- ✅ **Time Clarity**: All times displayed in familiar local format instead of UTC
- ✅ **Zero Setup**: Default implementation requires no API tokens
- ✅ **Opt-In Design**: New features are optional parameters (backward compatible)
- ✅ **Global Coverage**: Climate normals work worldwide via Open-Meteo
- ✅ **US Enhancement**: Optional NCEI integration for official US climate normals

### API Changes
- **Backward Compatible**: All new features are opt-in via optional parameters
- New optional parameters:
  - `get_current_conditions`: `include_normals` (boolean, default false)
  - `get_forecast`: `include_normals` (boolean, default false)
- New environment variable:
  - `NCEI_API_TOKEN`: Optional NCEI API token for US climate normals

### Performance
- Climate normals cached indefinitely (static data)
- Optimized historical data fetching (75% reduction by fetching only ±1 month)
- No performance impact when normals not requested
- Timezone formatting adds negligible overhead (<1ms)

## [1.1.0] - 2025-11-07

### Enhanced

#### Marine Conditions - Great Lakes & Coastal Bay Support
- **Enhanced `get_marine_conditions`** with dual-source support for inland lakes
  - **NOAA Data Integration**: Automatically uses NOAA gridpoint data for:
    - All 5 Great Lakes (Superior, Michigan, Huron, Erie, Ontario)
    - Major US coastal bays (Chesapeake Bay, San Francisco Bay, Tampa Bay, Puget Sound)
    - Lake Okeechobee and other large navigable inland waters
  - **Automatic Source Selection**: Intelligent geographic detection
    - Detects Great Lakes coordinates and uses NOAA marine data
    - Falls back to Open-Meteo for ocean locations and when NOAA data unavailable
    - Zero token overhead - no new parameters required
  - **Marine Data from NOAA**:
    - Wave height, wave period, wave direction (from gridpoint forecasts)
    - Wind speed, wind direction, wind gusts (in knots for marine use)
    - Current conditions with safety assessments
  - **Enhanced Coverage**: Addresses previous limitation where Great Lakes locations returned "N/A"
    - Traverse City, MI (Grand Traverse Bay) - now provides wave/wind data
    - Duluth, MN (Lake Superior) - full marine conditions
    - Cleveland, OH (Lake Erie) - complete wind/wave information
  - **Graceful Degradation**: Falls back to Open-Meteo if NOAA data unavailable
  - **Clear Data Source Attribution**: Output indicates whether data is from NOAA or Open-Meteo

### Technical Changes
- Added geographic detection utilities (`src/utils/geography.ts`):
  - `shouldUseNOAAMarine()`: Detects Great Lakes and coastal bay locations
  - `getGreatLakeRegion()`: Identifies which Great Lake contains coordinates
  - `getMajorCoastalBayRegion()`: Detects major US coastal bays
  - Bounding box definitions for all 5 Great Lakes and 5 major coastal areas
- Enhanced NOAA type definitions with marine forecast properties:
  - New interface: `GridpointMarineForecast` with 9 marine data fields
  - Added to `GridpointProperties`: waveHeight, wavePeriod, waveDirection, windWaveHeight, swellHeight/Direction
- Enhanced marine utilities (`src/utils/marine.ts`):
  - `extractNOAAMarineConditions()`: Extracts marine data from gridpoint response
  - `formatWindSpeed()`: Converts km/h to knots for marine display
  - New interface: `NOAAMarineConditions` for NOAA-sourced marine data
- Updated `marineConditionsHandler`:
  - Dual-source logic: tries NOAA first for Great Lakes/bays, falls back to Open-Meteo
  - Separate formatters: `formatNOAAMarineConditions()` and `formatOpenMeteoMarineConditions()`
  - Enhanced logging for source selection and fallback scenarios
- Updated service injection: handler now receives both `noaaService` and `openMeteoService`

### Testing
- Added comprehensive integration test suite (`tests/integration/great-lakes-marine.test.ts`):
  - Geographic detection validation (15 tests total)
  - NOAA marine data retrieval for all Great Lakes
  - Coastal bay detection (San Francisco Bay, Chesapeake Bay)
  - Open-Meteo fallback for ocean locations
  - Error handling and graceful degradation
  - Marine data format validation
- Added unit tests for geography utilities (`tests/unit/geography.test.ts`):
  - Bounding box validation for all regions (26 tests)
  - Edge case handling and boundary testing
  - No overlaps between Great Lakes and coastal bay regions

### Documentation
- Updated ROADMAP.md with v1.1.0 completion status
- No changes to tool descriptions (maintains lean design philosophy)
- Zero token overhead - existing tool description unchanged

### Benefits
- ✅ Great Lakes boaters/sailors now get accurate marine forecasts
- ✅ Addresses user feedback about N/A data for inland lakes
- ✅ No new tools added (maintains 8-tool count from v1.0.0)
- ✅ Zero token overhead (smart routing, no new parameters)
- ✅ Backward compatible (Open-Meteo remains default for ocean locations)
- ✅ Improves existing tool quality without API proliferation

## [0.6.0] - 2025-11-06

### Added

#### Marine Conditions Tool
- **NEW TOOL: `get_marine_conditions`** - Comprehensive marine weather for coastal and ocean areas
  - Global coverage via Open-Meteo Marine API
  - Current marine conditions:
    - **Significant Wave Height**: Average height of highest 1/3 of waves (meters and feet)
    - **Wave Direction**: Cardinal direction of wave propagation
    - **Wave Period**: Time between successive wave crests (longer = more powerful)
    - **Wind Waves**: Locally generated waves from current winds
      - Height, direction, period, and peak period
    - **Swell**: Long-period waves from distant weather systems
      - Height, direction, period, and peak period
    - **Ocean Currents**: Velocity and direction (m/s and knots)
  - Safety assessment with color-coded conditions:
    - 🟢 Calm (0-2m): Safe for most vessels
    - 🟡 Moderate (2-4m): Challenging for small craft
    - 🟠 Rough (4-6m): Hazardous for small vessels
    - 🔴 Very Rough (6-9m): Dangerous for most vessels
    - 🟤 High (>9m): Extremely dangerous
  - Optional 5-day marine forecast with daily summaries
  - Wave height categorization based on Douglas Sea Scale
  - Interpretation guidance for wave types and periods
  - Important disclaimer about coastal accuracy limitations
  - 1-hour cache for marine data

#### Severe Weather Probabilities
- **Enhanced `get_forecast`** with severe weather forecasting (US only)
  - New parameter: `include_severe_weather` (boolean, default: false)
  - Probabilistic severe weather data from NOAA gridpoint forecasts:
    - **Thunderstorm Probability**: Likelihood of thunder in next 48 hours
    - **Wind Gust Probabilities**: Categorized by intensity
      - 20+ mph, 30+ mph, 40+ mph, 50+ mph, 60+ mph thresholds
      - Shows highest risk category with percentage
    - **Tropical Storm Winds**: Probability of 39-73 mph winds
    - **Hurricane-Force Winds**: Probability of 74+ mph winds
    - **Lightning Activity Level**: 1-5 scale with qualitative description
  - Smart display logic:
    - Only shows significant probabilities (filters low-risk data)
    - Prioritizes highest wind gust category
    - Includes emoji indicators for quick visual assessment
  - Works with both daily and hourly forecast granularities
  - Graceful fallback if severe weather data unavailable
  - Maximum probability extraction over next 48 hours

### Technical Changes
- Added Open-Meteo Marine API integration
  - New service client for `marine-api.open-meteo.com`
  - Support for current, hourly, and daily marine data
  - Comprehensive wave, swell, and current parameters
- Enhanced NOAA gridpoint data with severe weather fields
  - New type definitions: `GridpointSevereWeather` interface
  - Added 11 new severe weather probability fields
  - Lightning activity level support
- New utility modules:
  - `src/utils/marine.ts`: Wave height categorization, safety assessment, activity suitability
  - Helper functions for wave/current formatting with unit conversions
- New handler: `src/handlers/marineConditionsHandler.ts`
- Enhanced forecast handler with severe weather formatting
  - `formatSevereWeather()`: Extracts and formats gridpoint probabilities
  - `getMaxProbabilityFromSeries()`: Time-windowed probability analysis
- Comprehensive test coverage:
  - `tests/test_marine_conditions.ts`: 7 integration tests for marine weather
  - `tests/test_severe_weather.ts`: 5 integration tests for severe forecasts
  - `tests/test_noaa_gridpoint.ts`: Gridpoint API exploration
- Updated version to 0.6.0 across all service user-agents

### Documentation
- Updated tool descriptions with marine and severe weather capabilities
- Added semantic trigger phrases for AI tool selection:
  - Marine: "ocean conditions", "wave height", "surf conditions", "safe to boat"
  - Severe weather: "thunderstorm chance", "wind gusts", "tropical storm"
- Enhanced safety disclaimers for marine navigation
- Added interpretation guides for wave conditions and severe weather probabilities

## [0.5.0] - 2025-11-06

### Added

#### Air Quality Tool
- **NEW TOOL: `get_air_quality`** - Comprehensive air quality monitoring with global coverage
  - Air Quality Index (AQI) with automatic region detection:
    - US AQI for United States locations (0-500 scale)
    - European EAQI for international locations (0-100+ scale)
  - Health recommendations based on AQI levels:
    - Categorized as Good, Moderate, Unhealthy for Sensitive Groups, Unhealthy, Very Unhealthy, or Hazardous
    - Specific cautionary statements for sensitive populations
    - Activity recommendations based on air quality
  - Pollutant concentrations:
    - PM2.5 (Fine Particulate Matter)
    - PM10 (Coarse Particulate Matter)
    - Ozone (O₃)
    - Nitrogen Dioxide (NO₂)
    - Sulfur Dioxide (SO₂)
    - Carbon Monoxide (CO)
    - Ammonia (NH₃) when available
    - Aerosol Optical Depth (atmospheric haze indicator)
  - UV Index with protection recommendations:
    - Categorized as Low, Moderate, High, Very High, or Extreme
    - Specific sun protection guidance
    - Clear sky UV index comparison
  - Optional hourly air quality forecasts (5-day outlook)
  - Smart AQI display prioritizing relevant index for location
  - 1-hour cache for current conditions

#### Fire Weather Enhancement
- **Enhanced `get_current_conditions`** with optional fire weather data (US only)
  - New parameter: `include_fire_weather` (boolean, default: false)
  - Fire danger indices from NOAA gridpoint data:
    - **Haines Index** (2-6 scale): Atmospheric stability and dryness affecting fire growth potential
      - Categorized as Low, Moderate, High, or Very High
      - Detailed fire behavior implications
    - **Grassland Fire Danger Index** (1-4 scale): Fire risk in grassland/rangeland fuels
    - **Red Flag Threat Index** (0-100 scale): Likelihood of Red Flag Warning conditions
  - Smoke dispersion metrics:
    - **Mixing Height**: Vertical extent of atmospheric mixing (affects smoke dispersion)
    - **Transport Wind Speed**: Wind speed for smoke transport and fire spread
  - Color-coded risk levels (Green, Yellow, Orange, Red)
  - Graceful degradation when fire weather data unavailable
  - 2-hour cache for gridpoint data

### Technical Changes
- Added Open-Meteo Air Quality API integration
  - New service client for `air-quality-api.open-meteo.com`
  - Support for current and forecast air quality data
  - Comprehensive pollutant and AQI parameter requests
- Added NOAA gridpoint data API integration
  - New methods: `getGridpointData()` and `getGridpointDataByCoordinates()`
  - Access to 60+ gridpoint forecast variables
  - Fire weather indices extraction and formatting
- New utility modules:
  - `src/utils/airQuality.ts`: AQI interpretation and health recommendations
  - `src/utils/fireWeather.ts`: Fire danger index interpretation
- New type definitions:
  - `OpenMeteoAirQualityResponse` and related types
  - `GridpointResponse` and fire weather property types
- Comprehensive test coverage:
  - `tests/test_air_quality.ts`: 10 integration tests for air quality
  - `tests/test_fire_weather.ts`: 6 integration tests for fire weather
- Updated version to 0.5.0 across all service user-agents

### Documentation
- Updated tool descriptions with air quality and fire weather capabilities
- Enhanced semantic trigger phrases for AI tool selection
- Added health and safety use case documentation

## [0.4.0] - 2025-11-06

### Added
- **NEW TOOL: `search_location`** - Geocoding for natural language location queries
  - Convert location names to coordinates (e.g., "Paris", "Tokyo", "San Francisco, CA")
  - Returns multiple results with relevance ranking
  - Location metadata: timezone, elevation, population, country, administrative regions
  - Feature type classification (capital, city, airport, etc.)
  - 30-day cache for location searches
  - Enables conversational queries like "What's the weather in London?"

- **Enhanced `get_forecast`** - Global coverage and extended forecasts
  - NEW parameter: `source` - Manual data source selection
    - `"auto"` (default): Intelligent routing based on location
    - `"noaa"`: Force NOAA API (US only, more detailed)
    - `"openmeteo"`: Force Open-Meteo API (global)
  - Extended forecast range: Up to 16 days (was 7 days)
  - Global forecast support via Open-Meteo Forecast API
  - Automatic US location detection (Continental, Alaska, Hawaii, territories)
  - Sunrise/sunset times with daylight duration
  - UV index for international locations
  - Wind direction conversion (degrees to cardinal directions)
  - Unified response format across data sources

- Open-Meteo service expansion
  - Added Forecast API client (`getForecast()` method)
  - Added Geocoding API client (`searchLocation()` method)
  - Multiple Axios clients for different Open-Meteo endpoints
  - Proper error handling and caching per endpoint

### Technical Changes
- Comprehensive location metadata in geocoding responses
- Smart data source routing based on coordinates
- Extended daily forecast support (16 days maximum)
- 2-hour cache for forecast data
- 30-day cache for location searches
- New integration tests:
  - `tests/test_search_location.ts`: 8 tests
  - `tests/test_global_forecasts.ts`: 9 tests

### Fixed
- Improved forecast accuracy for international locations
- Better error messages for out-of-range forecast requests

## [0.3.0] - 2025-11-05

### Added
- **NEW TOOL: `get_alerts`** - Weather alerts, watches, and warnings (US only)
  - Active weather alerts from NOAA
  - Severity levels: Extreme, Severe, Moderate, Minor
  - Urgency and certainty indicators
  - Effective/expiration times and affected areas
  - Automatic sorting by severity (most severe first)
  - Detailed instructions and recommended responses
  - 5-minute cache TTL for timely alert updates

- **Enhanced `get_forecast`** - Hourly forecasts and precipitation probability
  - NEW parameter: `granularity` - Choose forecast detail level
    - `"daily"` (default): Day/night forecast periods
    - `"hourly"`: Hour-by-hour detailed forecasts (up to 156 hours)
  - NEW parameter: `include_precipitation_probability` (default: true)
    - Shows chance of precipitation for each period
    - Helps users plan around rain/snow
  - Temperature trends in hourly forecasts
  - Humidity display for comfort assessment

- **Enhanced `get_current_conditions`** - Comprehensive weather details
  - **Heat Index**: Automatically shown when temperature > 80°F
  - **Wind Chill**: Automatically shown when temperature < 50°F
  - **24-Hour Temperature Range**: High and low from last 24 hours
  - **Wind Gusts**: Shown when 20%+ higher than sustained wind
  - **Enhanced Visibility**: Descriptive categories (clear, haze, fog, dense fog)
  - **Detailed Cloud Cover**: Cloud types and heights (e.g., "Scattered clouds at 3,500 ft")
  - **Recent Precipitation History**: Last 1, 3, and 6 hours
  - Intelligent display thresholds via `DisplayThresholds` config

### Technical Changes
- New NOAA endpoints:
  - `/alerts/active` with coordinate-based filtering
- Forecast period parsing for hourly data
- Smart display logic based on weather conditions
- Configurable display thresholds in `src/config/displayThresholds.ts`
- Enhanced type definitions for alerts and detailed observations

### Documentation
- Updated README with v0.3.0 features
- Tool descriptions enhanced for better AI understanding
- Added safety and planning use cases

## [0.2.0] - 2025-11-04

### Added
- Historical weather data support
- NOAA observation stations integration
- Open-Meteo Historical Weather API integration
- Caching system with configurable TTL
- Error handling and retry logic

## [0.1.0] - 2025-11-03

### Added
- Initial release
- Basic forecast support (NOAA API)
- Current conditions support
- MCP server implementation
- Claude Code integration

[Unreleased]: https://github.com/weather-mcp/weather-mcp/compare/v1.154.0...HEAD
[1.154.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.153.1...v1.154.0
[1.153.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.153.0...v1.153.1
[1.153.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.152.4...v1.153.0
[1.152.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.152.3...v1.152.4
[1.152.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.152.2...v1.152.3
[1.152.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.152.1...v1.152.2
[1.152.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.152.0...v1.152.1
[1.152.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.151.0...v1.152.0
[1.151.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.150.1...v1.151.0
[1.150.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.150.0...v1.150.1
[1.150.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.149.0...v1.150.0
[1.149.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.148.0...v1.149.0
[1.148.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.147.1...v1.148.0
[1.147.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.146.0...v1.147.1
[1.147.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.146.0...v1.147.0
[1.146.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.145.0...v1.146.0
[1.145.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.144.2...v1.145.0
[1.144.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.144.1...v1.144.2
[1.144.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.144.0...v1.144.1
[1.144.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.143.5...v1.144.0
[1.143.7]: https://github.com/weather-mcp/weather-mcp/compare/v1.143.6...v1.143.7
[1.143.6]: https://github.com/weather-mcp/weather-mcp/compare/v1.143.5...v1.143.6
[1.143.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.143.4...v1.143.5
[1.143.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.143.3...v1.143.4
[1.143.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.143.2...v1.143.3
[1.143.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.143.1...v1.143.2
[1.143.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.143.0...v1.143.1
[1.143.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.142.0...v1.143.0
[1.142.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.141.1...v1.142.0
[1.141.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.141.0...v1.141.1
[1.141.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.140.0...v1.141.0
[1.140.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.139.1...v1.140.0
[1.139.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.139.0...v1.139.1
[1.139.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.138.0...v1.139.0
[1.138.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.136.2...v1.138.0
[1.137.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.136.2...v1.137.0
[1.136.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.136.1...v1.136.2
[1.136.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.136.0...v1.136.1
[1.136.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.135.2...v1.136.0
[1.135.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.135.1...v1.135.2
[1.135.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.135.0...v1.135.1
[1.135.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.134.0...v1.135.0
[1.134.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.133.1...v1.134.0
[1.133.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.133.0...v1.133.1
[1.133.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.132.1...v1.133.0
[1.132.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.132.0...v1.132.1
[1.132.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.131.1...v1.132.0
[1.131.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.131.0...v1.131.1
[1.131.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.130.0...v1.131.0
[1.130.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.129.0...v1.130.0
[1.129.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.128.0...v1.129.0
[1.128.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.127.0...v1.128.0
[1.127.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.126.0...v1.127.0
[1.126.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.125.0...v1.126.0
[1.125.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.124.0...v1.125.0
[1.124.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.123.0...v1.124.0
[1.123.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.122.0...v1.123.0
[1.122.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.121.0...v1.122.0
[1.121.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.120.0...v1.121.0
[1.120.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.119.1...v1.120.0
[1.119.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.119.0...v1.119.1
[1.119.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.118.0...v1.119.0
[1.118.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.117.0...v1.118.0
[1.117.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.116.0...v1.117.0
[1.116.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.115.0...v1.116.0
[1.115.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.114.0...v1.115.0
[1.114.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.113.0...v1.114.0
[1.113.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.112.0...v1.113.0
[1.112.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.111.0...v1.112.0
[1.111.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.110.0...v1.111.0
[1.110.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.109.0...v1.110.0
[1.109.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.108.1...v1.109.0
[1.108.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.108.0...v1.108.1
[1.108.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.107.1...v1.108.0
[1.107.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.107.0...v1.107.1
[1.107.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.106.0...v1.107.0
[1.106.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.105.0...v1.106.0
[1.105.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.104.0...v1.105.0
[1.104.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.103.0...v1.104.0
[1.103.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.102.5...v1.103.0
[1.102.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.102.4...v1.102.5
[1.102.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.102.3...v1.102.4
[1.102.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.102.2...v1.102.3
[1.102.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.102.1...v1.102.2
[1.102.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.102.0...v1.102.1
[1.102.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.101.5...v1.102.0
[1.101.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.101.4...v1.101.5
[1.101.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.101.3...v1.101.4
[1.101.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.101.2...v1.101.3
[1.101.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.101.1...v1.101.2
[1.101.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.101.0...v1.101.1
[1.101.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.20...v1.101.0
[1.100.20]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.19...v1.100.20
[1.100.19]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.18...v1.100.19
[1.100.18]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.17...v1.100.18
[1.100.17]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.16...v1.100.17
[1.100.16]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.15...v1.100.16
[1.100.15]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.14...v1.100.15
[1.100.14]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.13...v1.100.14
[1.100.13]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.12...v1.100.13
[1.100.12]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.11...v1.100.12
[1.100.11]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.10...v1.100.11
[1.100.10]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.9...v1.100.10
[1.100.9]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.8...v1.100.9
[1.100.8]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.7...v1.100.8
[1.100.7]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.6...v1.100.7
[1.100.6]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.5...v1.100.6
[1.100.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.4...v1.100.5
[1.100.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.3...v1.100.4
[1.100.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.2...v1.100.3
[1.100.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.1...v1.100.2
[1.100.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.100.0...v1.100.1
[1.100.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.99.0...v1.100.0
[1.99.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.98.0...v1.99.0
[1.98.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.97.1...v1.98.0
[1.97.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.97.0...v1.97.1
[1.97.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.96.4...v1.97.0
[1.96.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.96.3...v1.96.4
[1.96.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.96.2...v1.96.3
[1.96.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.96.1...v1.96.2
[1.96.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.96.0...v1.96.1
[1.96.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.95.0...v1.96.0
[1.95.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.94.0...v1.95.0
[1.94.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.93.0...v1.94.0
[1.93.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.92.0...v1.93.0
[1.92.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.17...v1.92.0
[1.91.17]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.16...v1.91.17
[1.91.16]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.15...v1.91.16
[1.91.15]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.14...v1.91.15
[1.91.14]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.13...v1.91.14
[1.91.13]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.12...v1.91.13
[1.91.12]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.11...v1.91.12
[1.91.11]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.10...v1.91.11
[1.91.10]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.9...v1.91.10
[1.91.9]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.8...v1.91.9
[1.91.8]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.7...v1.91.8
[1.91.7]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.6...v1.91.7
[1.91.6]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.5...v1.91.6
[1.91.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.4...v1.91.5
[1.91.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.3...v1.91.4
[1.91.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.2...v1.91.3
[1.91.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.1...v1.91.2
[1.91.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.91.0...v1.91.1
[1.91.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.90.0...v1.91.0
[1.90.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.89.1...v1.90.0
[1.89.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.89.0...v1.89.1
[1.89.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.88.0...v1.89.0
[1.88.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.87.0...v1.88.0
[1.87.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.86.0...v1.87.0
[1.86.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.85.0...v1.86.0
[1.85.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.84.1...v1.85.0
[1.84.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.84.0...v1.84.1
[1.84.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.83.0...v1.84.0
[1.83.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.82.10...v1.83.0
[1.82.10]: https://github.com/weather-mcp/weather-mcp/compare/v1.82.9...v1.82.10
[1.82.9]: https://github.com/weather-mcp/weather-mcp/compare/v1.82.8...v1.82.9
[1.82.8]: https://github.com/weather-mcp/weather-mcp/compare/v1.82.7...v1.82.8
[1.82.7]: https://github.com/weather-mcp/weather-mcp/compare/v1.82.6...v1.82.7
[1.82.6]: https://github.com/weather-mcp/weather-mcp/compare/v1.82.5...v1.82.6
[1.82.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.82.4...v1.82.5
[1.82.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.82.3...v1.82.4
[1.82.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.82.2...v1.82.3
[1.82.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.82.1...v1.82.2
[1.82.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.82.0...v1.82.1
[1.82.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.81.1...v1.82.0
[1.81.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.81.0...v1.81.1
[1.81.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.80.5...v1.81.0
[1.80.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.80.4...v1.80.5
[1.80.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.80.3...v1.80.4
[1.80.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.80.2...v1.80.3
[1.80.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.80.1...v1.80.2
[1.80.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.80.0...v1.80.1
[1.80.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.79.2...v1.80.0
[1.79.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.79.1...v1.79.2
[1.79.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.79.0...v1.79.1
[1.79.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.78.0...v1.79.0
[1.78.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.77.0...v1.78.0
[1.77.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.76.0...v1.77.0
[1.76.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.75.1...v1.76.0
[1.75.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.75.0...v1.75.1
[1.75.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.40...v1.75.0
[1.74.40]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.39...v1.74.40
[1.74.39]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.38...v1.74.39
[1.74.38]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.37...v1.74.38
[1.74.37]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.36...v1.74.37
[1.74.36]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.35...v1.74.36
[1.74.35]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.34...v1.74.35
[1.74.34]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.33...v1.74.34
[1.74.33]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.32...v1.74.33
[1.74.32]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.31...v1.74.32
[1.74.31]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.30...v1.74.31
[1.74.30]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.29...v1.74.30
[1.74.29]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.28...v1.74.29
[1.74.28]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.27...v1.74.28
[1.74.27]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.26...v1.74.27
[1.74.26]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.25...v1.74.26
[1.74.25]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.24...v1.74.25
[1.74.24]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.23...v1.74.24
[1.74.23]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.22...v1.74.23
[1.74.22]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.21...v1.74.22
[1.74.21]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.20...v1.74.21
[1.74.20]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.19...v1.74.20
[1.74.19]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.18...v1.74.19
[1.74.18]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.17...v1.74.18
[1.74.17]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.16...v1.74.17
[1.74.16]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.15...v1.74.16
[1.74.15]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.14...v1.74.15
[1.74.14]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.13...v1.74.14
[1.74.13]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.12...v1.74.13
[1.74.12]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.11...v1.74.12
[1.74.11]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.10...v1.74.11
[1.74.10]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.9...v1.74.10
[1.74.9]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.8...v1.74.9
[1.74.8]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.7...v1.74.8
[1.74.7]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.6...v1.74.7
[1.74.6]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.5...v1.74.6
[1.74.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.4...v1.74.5
[1.74.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.3...v1.74.4
[1.74.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.2...v1.74.3
[1.74.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.1...v1.74.2
[1.74.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.74.0...v1.74.1
[1.74.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.73.0...v1.74.0
[1.73.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.72.0...v1.73.0
[1.72.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.71.0...v1.72.0
[1.71.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.70.0...v1.71.0
[1.70.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.22...v1.70.0
[1.69.22]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.21...v1.69.22
[1.69.21]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.20...v1.69.21
[1.69.20]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.19...v1.69.20
[1.69.19]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.18...v1.69.19
[1.69.18]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.17...v1.69.18
[1.69.17]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.16...v1.69.17
[1.69.16]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.15...v1.69.16
[1.69.15]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.14...v1.69.15
[1.69.14]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.13...v1.69.14
[1.69.13]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.12...v1.69.13
[1.69.12]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.11...v1.69.12
[1.69.11]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.10...v1.69.11
[1.69.10]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.9...v1.69.10
[1.69.9]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.8...v1.69.9
[1.69.8]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.7...v1.69.8
[1.69.7]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.6...v1.69.7
[1.69.6]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.5...v1.69.6
[1.69.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.4...v1.69.5
[1.69.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.3...v1.69.4
[1.69.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.2...v1.69.3
[1.69.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.1...v1.69.2
[1.69.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.69.0...v1.69.1
[1.69.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.68.0...v1.69.0
[1.68.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.67.0...v1.68.0
[1.67.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.66.0...v1.67.0
[1.66.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.65.0...v1.66.0
[1.65.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.64.0...v1.65.0
[1.64.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.63.1...v1.64.0
[1.63.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.63.0...v1.63.1
[1.63.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.62.0...v1.63.0
[1.62.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.61.4...v1.62.0
[1.61.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.61.3...v1.61.4
[1.61.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.61.2...v1.61.3
[1.61.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.61.1...v1.61.2
[1.61.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.61.0...v1.61.1
[1.61.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.60.5...v1.61.0
[1.60.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.60.4...v1.60.5
[1.60.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.60.3...v1.60.4
[1.60.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.60.2...v1.60.3
[1.60.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.60.1...v1.60.2
[1.60.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.60.0...v1.60.1
[1.60.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.59.0...v1.60.0
[1.59.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.58.0...v1.59.0
[1.58.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.57.0...v1.58.0
[1.57.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.56.0...v1.57.0
[1.56.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.55.0...v1.56.0
[1.55.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.18...v1.55.0
[1.54.18]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.17...v1.54.18
[1.54.17]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.16...v1.54.17
[1.54.16]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.15...v1.54.16
[1.54.15]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.14...v1.54.15
[1.54.14]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.13...v1.54.14
[1.54.13]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.12...v1.54.13
[1.54.12]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.11...v1.54.12
[1.54.11]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.10...v1.54.11
[1.54.10]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.9...v1.54.10
[1.54.9]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.8...v1.54.9
[1.54.8]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.7...v1.54.8
[1.54.7]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.6...v1.54.7
[1.54.6]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.5...v1.54.6
[1.54.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.4...v1.54.5
[1.54.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.3...v1.54.4
[1.54.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.2...v1.54.3
[1.54.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.1...v1.54.2
[1.54.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.54.0...v1.54.1
[1.54.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.53.0...v1.54.0
[1.53.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.52.9...v1.53.0
[1.52.9]: https://github.com/weather-mcp/weather-mcp/compare/v1.52.8...v1.52.9
[1.52.8]: https://github.com/weather-mcp/weather-mcp/compare/v1.52.7...v1.52.8
[1.52.7]: https://github.com/weather-mcp/weather-mcp/compare/v1.52.6...v1.52.7
[1.52.6]: https://github.com/weather-mcp/weather-mcp/compare/v1.52.5...v1.52.6
[1.52.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.52.4...v1.52.5
[1.52.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.52.3...v1.52.4
[1.52.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.52.2...v1.52.3
[1.52.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.52.1...v1.52.2
[1.52.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.52.0...v1.52.1
[1.52.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.51.0...v1.52.0
[1.51.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.50.0...v1.51.0
[1.50.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.49.0...v1.50.0
[1.49.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.48.0...v1.49.0
[1.48.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.47.0...v1.48.0
[1.47.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.46.0...v1.47.0
[1.46.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.45.1...v1.46.0
[1.45.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.45.0...v1.45.1
[1.45.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.44.1...v1.45.0
[1.44.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.44.0...v1.44.1
[1.44.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.43.0...v1.44.0
[1.43.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.42.0...v1.43.0
[1.42.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.41.0...v1.42.0
[1.41.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.40.5...v1.41.0
[1.40.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.40.4...v1.40.5
[1.40.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.40.3...v1.40.4
[1.40.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.40.2...v1.40.3
[1.40.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.40.1...v1.40.2
[1.40.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.40.0...v1.40.1
[1.40.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.39.0...v1.40.0
[1.39.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.38.0...v1.39.0
[1.38.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.37.1...v1.38.0
[1.37.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.37.0...v1.37.1
[1.37.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.36.14...v1.37.0
[1.36.14]: https://github.com/weather-mcp/weather-mcp/compare/v1.36.13...v1.36.14
[1.36.13]: https://github.com/weather-mcp/weather-mcp/compare/v1.36.12...v1.36.13
[1.36.12]: https://github.com/weather-mcp/weather-mcp/compare/v1.36.11...v1.36.12
[1.36.11]: https://github.com/weather-mcp/weather-mcp/compare/v1.36.10...v1.36.11
[1.36.10]: https://github.com/weather-mcp/weather-mcp/compare/v1.36.9...v1.36.10
[1.36.9]: https://github.com/weather-mcp/weather-mcp/compare/v1.36.8...v1.36.9
[1.36.8]: https://github.com/weather-mcp/weather-mcp/compare/v1.36.7...v1.36.8
[1.36.7]: https://github.com/weather-mcp/weather-mcp/compare/v1.36.6...v1.36.7
[1.36.6]: https://github.com/weather-mcp/weather-mcp/compare/v1.36.5...v1.36.6
[1.36.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.36.4...v1.36.5
[1.36.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.36.3...v1.36.4
[1.36.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.36.2...v1.36.3
[1.36.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.36.1...v1.36.2
[1.36.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.36.0...v1.36.1
[1.36.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.32...v1.36.0
[1.35.32]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.31...v1.35.32
[1.35.31]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.30...v1.35.31
[1.35.30]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.29...v1.35.30
[1.35.29]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.28...v1.35.29
[1.35.28]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.27...v1.35.28
[1.35.27]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.26...v1.35.27
[1.35.26]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.25...v1.35.26
[1.35.25]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.24...v1.35.25
[1.35.24]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.23...v1.35.24
[1.35.23]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.22...v1.35.23
[1.35.22]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.21...v1.35.22
[1.35.21]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.20...v1.35.21
[1.35.20]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.19...v1.35.20
[1.35.19]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.18...v1.35.19
[1.35.18]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.17...v1.35.18
[1.35.17]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.16...v1.35.17
[1.35.16]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.15...v1.35.16
[1.35.15]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.14...v1.35.15
[1.35.14]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.13...v1.35.14
[1.35.13]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.12...v1.35.13
[1.35.12]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.11...v1.35.12
[1.35.11]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.10...v1.35.11
[1.35.10]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.9...v1.35.10
[1.35.9]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.8...v1.35.9
[1.35.8]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.7...v1.35.8
[1.35.7]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.6...v1.35.7
[1.35.6]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.5...v1.35.6
[1.35.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.4...v1.35.5
[1.35.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.3...v1.35.4
[1.35.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.2...v1.35.3
[1.35.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.1...v1.35.2
[1.35.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.35.0...v1.35.1
[1.35.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.34.9...v1.35.0
[1.34.9]: https://github.com/weather-mcp/weather-mcp/compare/v1.34.8...v1.34.9
[1.34.8]: https://github.com/weather-mcp/weather-mcp/compare/v1.34.7...v1.34.8
[1.34.7]: https://github.com/weather-mcp/weather-mcp/compare/v1.34.6...v1.34.7
[1.34.6]: https://github.com/weather-mcp/weather-mcp/compare/v1.34.5...v1.34.6
[1.34.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.34.4...v1.34.5
[1.34.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.34.3...v1.34.4
[1.34.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.34.2...v1.34.3
[1.34.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.34.1...v1.34.2
[1.34.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.34.0...v1.34.1
[1.34.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.23...v1.34.0
[1.33.23]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.22...v1.33.23
[1.33.22]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.21...v1.33.22
[1.33.21]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.20...v1.33.21
[1.33.20]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.19...v1.33.20
[1.33.19]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.18...v1.33.19
[1.33.18]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.17...v1.33.18
[1.33.17]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.16...v1.33.17
[1.33.16]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.15...v1.33.16
[1.33.15]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.14...v1.33.15
[1.33.14]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.13...v1.33.14
[1.33.13]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.12...v1.33.13
[1.33.12]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.11...v1.33.12
[1.33.11]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.10...v1.33.11
[1.33.10]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.9...v1.33.10
[1.33.9]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.8...v1.33.9
[1.33.8]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.7...v1.33.8
[1.33.7]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.6...v1.33.7
[1.33.6]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.5...v1.33.6
[1.33.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.4...v1.33.5
[1.33.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.3...v1.33.4
[1.33.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.2...v1.33.3
[1.33.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.1...v1.33.2
[1.33.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.33.0...v1.33.1
[1.33.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.32.1...v1.33.0
[1.32.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.32.0...v1.32.1
[1.32.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.31.5...v1.32.0
[1.31.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.31.4...v1.31.5
[1.31.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.31.3...v1.31.4
[1.31.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.31.2...v1.31.3
[1.31.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.31.1...v1.31.2
[1.31.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.31.0...v1.31.1
[1.31.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.30.1...v1.31.0
[1.30.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.30.0...v1.30.1
[1.30.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.29.3...v1.30.0
[1.29.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.29.2...v1.29.3
[1.29.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.29.1...v1.29.2
[1.29.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.29.0...v1.29.1
[1.29.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.28.1...v1.29.0
[1.28.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.28.0...v1.28.1
[1.28.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.27.1...v1.28.0
[1.27.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.27.0...v1.27.1
[1.27.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.26.0...v1.27.0
[1.26.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.18...v1.26.0
[1.25.18]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.17...v1.25.18
[1.25.17]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.16...v1.25.17
[1.25.16]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.15...v1.25.16
[1.25.15]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.14...v1.25.15
[1.25.14]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.13...v1.25.14
[1.25.13]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.12...v1.25.13
[1.25.12]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.11...v1.25.12
[1.25.11]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.10...v1.25.11
[1.25.10]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.9...v1.25.10
[1.25.9]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.8...v1.25.9
[1.25.8]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.7...v1.25.8
[1.25.7]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.6...v1.25.7
[1.25.6]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.5...v1.25.6
[1.25.5]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.4...v1.25.5
[1.25.4]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.3...v1.25.4
[1.25.3]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.2...v1.25.3
[1.25.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.1...v1.25.2
[1.25.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.25.0...v1.25.1
[1.25.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.24.0...v1.25.0
[1.24.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.23.0...v1.24.0
[1.23.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.22.0...v1.23.0
[1.22.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.21.0...v1.22.0
[1.21.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.20.0...v1.21.0
[1.20.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.19.0...v1.20.0
[1.19.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.18.0...v1.19.0
[1.18.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.14.0...v1.18.0
[1.14.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.13.0...v1.14.0
[1.13.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.11.1...v1.13.0
[1.11.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.11.0...v1.11.1
[1.11.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.8.2...v1.11.0
[1.8.2]: https://github.com/weather-mcp/weather-mcp/compare/v1.8.1...v1.8.2
[1.8.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.8.0...v1.8.1
[1.8.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.7.1...v1.8.0
[1.7.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.6.1...v1.7.1
[1.6.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.4.0...v1.6.1
[1.4.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/weather-mcp/weather-mcp/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/weather-mcp/weather-mcp/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/weather-mcp/weather-mcp/compare/v0.4.0...v1.0.0
[0.4.0]: https://github.com/weather-mcp/weather-mcp/compare/v0.2.0...v0.4.0
[0.2.0]: https://github.com/weather-mcp/weather-mcp/compare/v0.1.2...v0.2.0
[0.1.2]: https://github.com/weather-mcp/weather-mcp/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/weather-mcp/weather-mcp/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/weather-mcp/weather-mcp/releases/tag/v0.1.0
