# Coverage & Limitations

Being honest about what free public data can and can't do.

**This is not an official warning service.** Do not rely on this server as your sole source for safety-critical decisions. Always consult official warnings and forecasts. A banner, line or section that is missing is never an all-clear.

**On this page:** [At a glance](#at-a-glance) · [Forecasts](#forecasts) · [Current conditions](#current-conditions) · [Weather alerts](#weather-alerts) · [Historical weather](#historical-weather) · [Air quality, smoke and pollen](#air-quality-smoke-and-pollen) · [Marine conditions](#marine-conditions) · [Rivers](#rivers) · [Wildfires](#wildfires) · [Lightning](#lightning) · [Request limits](#request-limits)

## At a glance

| Capability | Global | US-only |
|-----------|--------|---------|
| Forecasts (up to 16 days) | ✅ (in Malaysia, the official MET Malaysia district forecast below the model forecast, daily, up to 7 days; in Canada, Environment Canada's own worded forecast below the model forecast, daily, up to 7 days, where a listed place is within 10 km; in Singapore, NEA's own two-hour forecast below the forecast, on daily, hourly and minutely; in Norway, Sweden, Finland and Denmark, MET Norway's radar nowcast on minutely, where the radar reaches) | Richer detail via NOAA, but NOAA publishes only 7 days daily / ~6.5 days hourly — a longer request is disclosed, not silently truncated |
| Historical weather (1940+) | ✅ (>7 days old; in Sweden, Switzerland, Germany, Austria, Belgium, Czechia, Finland, Denmark, Greenland, Slovenia, Estonia, Canada and Japan, measured daily values of the national weather service below the model data, where a suitable station is near; in England, measured rain in the last 24 hours, where a rain gauge is near) | Station-level detail for last 7 days |
| Air quality, marine, lightning | ✅ | — |
| Radar | Partial: only where RainViewer receives a weather radar, so not the open ocean and hardly any polar region. A blank place has no precipitation or no radar; the picture cannot tell which | — |
| Current conditions | ✅ (model data, or real station observations via `source="metar"`; in Singapore, measured NEA readings below either one; in Canada, a measured ECCC station reading below either one, where a station is near; in Finland, Denmark, Greenland, the Faroe Islands, Austria, Sweden, Switzerland, Germany, Slovenia, Czechia, Latvia, Belgium, the Netherlands, Norway, South Tyrol and Trentino (Italy), a measured station reading below the model data, where a station is near; elsewhere, the report of an airport within 25 km below the model data, where there is one) | Station observations via NOAA (richer detail) |
| Weather alerts | ✅ US, Canada, 38 European countries, India, the Philippines, Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia, New Zealand, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, the Dominican Republic, Malaysia, Algeria, and Japan keyless; ~45+ more territories with an optional key | NWS zone-level precision; Europe, India, the Philippines, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, the Dominican Republic and Algeria country-level; Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia and New Zealand polygon-level; Japan warning-area level; Malaysia one national list, never a ✅ |
| River conditions | ✅ (GloFAS modeled discharge; Environment Agency gauge observations in Great Britain; ECCC hydrometric station observations in Canada, unbanded; measured gauges on the federal waterways in Germany and at the public stations in France, measured flow at SMHI stations in Sweden, and measured gauges of CHMI in Czechia, FOEN in Switzerland and LVĢMC in Latvia, below the modeled answer) | Gauge observations + official flood stages via NWPS |
| Wildfires | ✅ (FIRMS satellite detections; EFFIS fire danger forecast in Europe, North Africa and much of the Middle East) | Named incidents with acreage + containment via NIFC |
| Fire weather (`get_current_conditions`) | ✅ (computed Fosberg index + dryness context) | NOAA-published Haines, grassland, red-flag indices; the county's (or county-equivalent's) weekly US Drought Monitor categories on every source; NOAA's drought outlook at the point, for one month and about three months |
| Aviation weather (TAF, METAR, SIGMETs, pilot reports) | ✅ (international SIGMETs as received by the Aviation Weather Center) | G-AIRMETs (contiguous US only) |
| Pollen | 🇪🇺 Europe keyless (CAMS, grains/m³); elsewhere needs an optional key | Universal Pollen Index with `GOOGLE_POLLEN_API_KEY` |

## Forecasts

### NOAA hourly and daily forecasts (US)

**A US hourly forecast and a US daily forecast come from the same NOAA product, and that product is human-adjusted.** Its precipitation probability is a chance over the whole grid box, republished on the forecaster's cadence rather than a model run's, so at hourly resolution it can legitimately disagree with `source="openmeteo"`'s faster model view — neither is wrong.

`source="auto"` picks NOAA on geography alone and now says so on every hourly response, with the `**Updated:**` header line showing when NOAA last published the grid. Daily forecasts are unaffected.

### MET Malaysia district forecast

The MET Malaysia section on daily forecasts is **one forecast for a whole district, not for the requested point**. The boundaries are simplified, so a point close to a district line can get the neighbour's forecast.

A few districts that MET Malaysia forecasts separately, Bario among them, show the older district with a line that says so. Lojing and some small islands, such as Sipadan, have no section. The source gives no issue time. The wording is translated from Malay by this server.

It is not a warning service. The section is left out silently when the source is slow, limits requests or fails, or when the server cannot confirm that the place is in Malaysia, so its absence says nothing about the weather. `get_weather_summary` does not include it.

### Environment Canada forecast

The Environment Canada section on daily forecasts is **one forecast for a whole region, not for the requested point**. It is for the nearest city or named place within 10 km with a forecast from the last 18 hours, and it names the place, its distance, the region and the issue time. In the mountains that place can be far above or below your point.

The text is Environment Canada's own English, in metric units whatever your unit settings. A period that has already ended can still be listed.

It is not a warning service: use `get_alerts` for warnings. The section is left out silently when no place qualifies, when ECCC is slow or cannot be reached, or when the server cannot confirm that the place is in Canada, so its absence says nothing about the weather. `get_weather_summary` does not include it.

### Singapore two-hour forecast

The NEA section on daily, hourly and minutely forecasts is **one word for a named area, not for the requested point**. NEA publishes a reference point for each of its 47 areas and no borders, so the server takes the area with the nearest reference point, within 6 km, and gives the distance.

It shows NEA's newest forecast only until its two-hour period ends, with the issue time. It is not a warning service. The section is left out silently when no period is running, when NEA gives no word for that area, when the source is slow or fails, or when the server cannot confirm that the place is in Singapore. So its absence says nothing about the weather, and it never means dry weather. `get_weather_summary` does not include it.

### Radar nowcast in the Nordic countries

With `granularity: "minutely"` on `source: "auto"`, MET Norway's radar nowcast answers in Norway, Sweden, Finland and Denmark. It moves the present radar picture forward for a little under two hours, so **rain or snow that forms later is not in it**.

The radar has gaps. In Jutland it gave no rates when this was tested, and mountains block it in parts of Norway, such as Jotunheimen. There the 15-minute model (ICON-D2, up to about 58° N) answers, and further north neither source does: the answer says so, and never that it will be dry. Svalbard, Jan Mayen, Iceland, the Faroe Islands and Greenland are not covered. `get_weather_summary` does not include it.

## Current conditions

### Model values and station readings

International current conditions default to **model-interpolated** values at the exact coordinates. `source="metar"` returns a **real instrument reading** instead — but from the nearest airport, which may be tens of km away and up to an hour old. The output always names the station, its distance and bearing, and the observation age, so the tradeoff is visible rather than assumed. METAR coverage follows airports, so remote land and open ocean have real gaps.

In Singapore, and near an Environment and Climate Change Canada station in Canada, a separate section of measured readings follows either answer (see below).

### Measured readings in Canada

The measured Canadian reading on current conditions is **one station, not the requested point**. It is the nearest Environment and Climate Change Canada station within 25 km with a usable temperature, and it can be much higher or lower than your point, so the section gives its elevation. It can also repeat the station that `source="metar"` shows.

Stations report once an hour, so an age of up to about 80 minutes is normal; a report over 90 minutes old is not shown. Precipitation is the hour's total at that station and counts melted snow, so `0.0 mm` does not mean it is dry where you are.

The section is left out silently when no station has a usable report, when ECCC cannot be reached, or when the server cannot confirm that the place is in Canada, so its absence says nothing about the weather. `get_weather_summary` does not include it.

### Measured readings in Finland, Denmark, Greenland, the Faroe Islands, Austria, Sweden, Switzerland, Germany, Slovenia, Czechia, Latvia, Belgium, the Netherlands, Norway, South Tyrol and Trentino

The measured reading on current conditions in these sixteen places is **one station, not the requested point**. It is the nearest station of the national weather service (in South Tyrol and Trentino, of the province) within 25 km that has a usable temperature at most 60 minutes old (90 in Sweden, Czechia and Latvia, where the service publishes once an hour, in Norway, where many stations report once an hour, and in Germany, where DWD writes its files every half hour) and stands within 200 m of the point's elevation; the 200 m are this project's own limit. For the Netherlands and Norway, Svalbard included, the height is that of the ground in a terrain model, because the source gives none for its stations. The values of DMI, GeoSphere Austria, MeteoSwiss, South Tyrol and Trentino are raw and not checked, DWD's and CHMI's quality checks of their values are not complete, LVĢMC's values had only a basic check, RMI's are not validated yet, and the service behind the Dutch and Norwegian values states no quality check. The Dutch, Norwegian, South Tyrolean and Trentino readings have no wind, and the Dutch, South Tyrolean and Trentino ones no precipitation. A station whose temperature is more than 25 °C from the model's is not used, because that is most likely a broken sensor; this limit is the project's own too. The next suitable station takes its place; in Germany, Slovenia, Czechia, the Netherlands, Norway and Trentino only one more is tried.

In Italy the section uses the stations of two provinces only, and each place has one of them. Places in Trentino use those of the Autonomous Province of Trento (Meteotrentino), and so do places outside it south of 46° N, for example Asiago or Malcesine. South Tyrol, and places in Belluno or Lombardy north of 46° N, use those of the Autonomous Province of Bolzano – South Tyrol. The limit of 25 km holds everywhere, and the rest of Italy has no provincial station.

`0.0 mm` does not mean it is dry where you are. The section appears below the default Open-Meteo report only, not with `source="metar"`.

It is left out silently when no station passes these rules, when the service is slow or cannot be reached, or when the server cannot confirm the country, so its absence says nothing about the weather. `get_weather_summary` does not include it.

### Station reports in 50 more countries

In Algeria, Argentina, Bangladesh, Belarus, Belize, Brazil, Bulgaria, Chad, Chile, China, Colombia, the Comoros, Costa Rica, Côte d'Ivoire, Djibouti, Eswatini, Ethiopia, France, Ghana, Honduras, India, Indonesia, Iran, Japan, Kazakhstan, Kenya, Kyrgyzstan, Mali, Mexico, Morocco, Namibia, New Zealand, Nigeria, Niue, Pakistan, Paraguay, Peru, the Philippines, Poland, Russia, Serbia, South Africa, South Korea, Tanzania, Thailand, Tokelau, Ukraine, Uruguay, Venezuela and Zambia, the default answer can end with **one station's latest report, not a value for the requested point**. The limits are 25 km, 200 m of elevation, 25 °C of difference from the model and an age of 120 minutes; they are this project's own. The reports come through the WMO Information System (WIS2).

How often there is such a report differs much. In a count of 30 December 2026 (two hours of one night, UTC), 1,800 stations in 39 of these countries were current and had no airport report within 25 km. The other nine countries (Bangladesh, Belarus, Bulgaria, China, India, Pakistan, the Philippines, Russia and Venezuela) send a report every three hours, so the section comes and goes there. In Colombia two of three stations sent no temperature. In Kazakhstan many reports are three-hourly too. Romania and Mauritania are left out because their data have no entry in the WIS2 catalogue. Niue and Tokelau were added on 1 January 2027, with one hourly station each: Niue's airport, and Nukunonu in Tokelau. Atafu and Fakaofo are more than 25 km from it and get no section. Papua New Guinea is left out because its stations sent too few reports: the best one had three in a day that could be used. Many other countries send no report that can be read this way.

The values are not checked by this server. Precipitation is not shown, and wind only when it is a 10-minute average. The section is left out silently, so its absence says nothing about the weather. `get_weather_summary` does not include it.

### Airport report below model values

Where no national section stands, the default answer outside the US can end with **one airport's latest report, not a value for the requested point**. The limits are 25 km, 200 m of elevation, 25 °C of difference from the model and an age of 90 minutes; they are this project's own. So La Paz has none, because its airport is some 400 m above the city, nor has Nouméa, whose airport is 37 km away. On 1 January 2027 Suva, Nadi, Tarawa, Apia, Nukuʻalofa, Port Vila, Rarotonga, Tbilisi and Guatemala City had a current report. Some airports report every few hours or not at night (Nauru, Honiara, Port Moresby), so the section comes and goes there.

Most airports give whole degrees Celsius. The values are not checked by this server. The section is left out silently, also when the source is slow, so its absence says nothing about the weather. `get_weather_summary` does not include it.

### Measured readings in Singapore

The measured Singapore readings on current conditions are **single stations, not the requested point**. Each line uses the nearest station within 10 km that has a value, so the lines can name different stations, and NEA may correct a reading later. Rain is one gauge's total for 5 minutes, so `0.0 mm` does not mean it is dry where you are. The level word is NEA's own, and the section is not heat advice.

Readings over 60 minutes old are not shown. A line or the whole section is left out silently when data.gov.sg cannot be reached, so a missing one says nothing about the heat or the rain. Wind is not included, and neither is the section in `get_weather_summary`.

### Mountain snowpack (SNOTEL)

The mountain snowpack section on current conditions is **measured at the SNOTEL site, not at the requested point**, and snowpack changes sharply with elevation and exposure; the section names the site's elevation and its distance and direction from the point, and says so on every answer. It appears only within 25 km of an active SNOTEL site (western US and Alaska) and is left out silently when NRCS cannot be reached, so its absence does not mean there is no snow. `get_weather_summary` does not include it.

### Frostbite and heat-stress lines

Frostbite-risk and heat-stress (WBGT) lines, on current conditions (every source, including `source="metar"`) and on forecast days (both the NOAA and Open-Meteo paths), are **estimated by this server** from temperature, humidity, and wind — not agency-published ratings.

The exception is the NOAA forecast's heat line: where the NWS grid publishes a usable WBGT forecast for the day, the line uses NWS's value, says `(NWS forecast)`, and carries no full-sun caveat; the estimate below applies where it does not. The NWS HeatRisk line on NOAA forecast days (contiguous US) is NWS's own rating, in NWS's words.

The WBGT in the Singapore section on current conditions is also outside this: NEA measured it, the level word is NEA's, and it does not change the estimated line above it.

Where NWS publishes a wind chill (a NOAA station on current conditions, the NWS grid on a NOAA forecast), the frostbite line bands off that published value; elsewhere the wind chill is computed with the standard 2001 North American model; the frostbite time bands are adapted from Environment Canada's published categories and the estimated WBGT is the Australian Bureau of Meteorology's *simplified* estimate, which assumes full sun and light wind and so can overestimate in shade or overcast; the heat line says so when the reading is at night or under an overcast sky.

Exertion thresholds also genuinely shift with acclimatization. Treat both as context, not as an occupational-safety determination.

### Fire weather index

Non-US fire weather on `get_current_conditions` is a **Fosberg Fire Weather Index computed by this server** from current model values — or, with `source="metar"`, from the station's reported values — not an agency-published rating — US locations get NOAA's own Haines/grassland/red-flag indices instead. The output says which it is and defers to national fire authorities; its category bands are a project heuristic.

The fire danger forecast on `get_wildfire_info` is a different index: it uses EFFIS's own Fire Weather Index and EFFIS's own classes, so the two are not comparable.

### US Drought Monitor

The US Drought Monitor line in the fire-weather section is **county level**: its percentages are shares of the county's (or county-equivalent's) area on the latest weekly map, not a reading at the point. It appears only where Census.gov returns a county and USDM publishes a statistic for it, and it is left out silently when either lookup fails, so its absence does not mean there is no drought.

NOAA's drought outlook line below it is a **forecast**, and it is about **the point, not the county**. It gives the words of the Climate Prediction Center's monthly and seasonal maps, for the 50 states and Puerto Rico, when at least one map has a drought word there. The maps have gaps at some places on the coast (Miami and San Juan among them), and there is no line for Guam or the US Virgin Islands. A gap, a failed map or a slow one is "not available here", never "No drought", and no line says nothing about drought. [Details](./TOOLS.md#drought-outlook)

## Weather alerts

### Countries with official warnings

`get_alerts` and `get_weather_summary` read the official warnings of the countries and territories in this table, with no key. Anywhere else nothing is read unless you set the optional [Google key](#google-weather-alerts-optional-key): the answer then says that no warnings were checked, that this is not an all-clear, and links to this table. Ask the national weather service there.

A country in the table can still have no all-clear, or places that its service does not cover; the sections below say where. The overseas places of France, the Netherlands and Norway are not covered by the row of their country.

| Country or territory | Service | How warnings are matched |
|---|---|---|
| United States, Puerto Rico, Guam, Northern Mariana Islands, U.S. Virgin Islands, American Samoa | NOAA National Weather Service | to the point |
| Canada | Environment and Climate Change Canada | to the point |
| Japan | Japan Meteorological Agency | by warning area |
| Malaysia | MET Malaysia, its national list | for the whole country |
| Svalbard, Jan Mayen | MET Norway | by drawn area |
| Estonia, Latvia, Norway, Sweden, Switzerland, United Kingdom | The national service, through EUMETNET MeteoAlarm | for the whole country, those for the point first |
| Austria, Belgium, Bosnia and Herzegovina, Bulgaria, Croatia, Cyprus, Czechia, Denmark, Finland, France, Germany, Greece, Hungary, Iceland, Ireland, Israel, Italy, Lithuania, Luxembourg, Malta, Moldova, Montenegro, Netherlands, North Macedonia, Poland, Portugal, Romania, Serbia, Slovakia, Slovenia, Spain, Ukraine | The national service, through EUMETNET MeteoAlarm | for the whole country |
| Argentina | SMN Argentina | by drawn area |
| Brazil | INMET | by drawn area |
| Colombia | IDEAM | by drawn area |
| Indonesia | BMKG | by drawn area |
| Mexico | SMN-CONAGUA | by drawn area |
| New Zealand | MetService | by drawn area |
| Saudi Arabia | NCM | by drawn area |
| Thailand | TMD | by drawn area |
| India | NDMA SACHET | by drawn area, where it can be loaded |
| Algeria | Office National de la Météorologie | for the whole country |
| Bahrain | Bahrain Meteorological Directorate | for the whole country |
| Belize | National Meteorological Service of Belize | for the whole country |
| Botswana | Botswana Department of Meteorological Services | for the whole country |
| Cameroon | Cameroon National Meteorology Department | for the whole country |
| Costa Rica | IMN | for the whole country |
| Dominican Republic | INDOMET | for the whole country |
| Ecuador | INAMHI | for the whole country |
| Egypt | Egyptian Meteorological Authority | for the whole country |
| Libya | Libyan National Meteorological Center | for the whole country |
| Madagascar | Météo Madagascar | for the whole country |
| Nigeria | NiMet | for the whole country |
| Panama | IMHPA | for the whole country |
| Paraguay | DMH-DINAC | for the whole country |
| Philippines | PAGASA-DOST | for the whole country |
| Qatar | Qatar Civil Aviation Authority | for the whole country |
| Solomon Islands | Solomon Islands Meteorological Service | for the whole country |
| Tanzania | Tanzania Meteorological Authority | for the whole country |
| Turks and Caicos Islands | TCI Emergency Alerts service | for the whole country |

### Europe

European alerts are matched at **country level** — most of the keyless MeteoAlarm feeds carry no region polygons, and the server reads them for Norway, Sweden, Switzerland, the United Kingdom, Estonia and Latvia only, so warnings for a large country may not affect the requested point; the output says so.

In mainland Norway, Sweden, Switzerland, the United Kingdom, Estonia and Latvia the warnings for the point come first and the others follow. The drawn areas are rough, so none for the point is not an all-clear, and a warning drawn within 5 km counts as one for the point.

The Netherlands, and any other country whose full list is too slow or too large to load, is read from MeteoAlarm's short list, which leaves out warnings that start after tomorrow and warnings with no end time; the output says so and never gives an all-clear.

The feeds of France, the Netherlands and Norway do not cover their overseas places (Réunion, Bonaire and others): there the answer says that no warnings were checked and that this is not an all-clear, and names the official service where there is one.

### Norway, Svalbard and Jan Mayen

For Svalbard and Jan Mayen the server reads MET Norway's own warnings and matches them to the point; it never gives an all-clear there, because land warnings were seen only for the area around Longyearbyen.

The avalanche danger in Norway and Svalbard is NVE's level for a whole region, not for one slope; the heights and slope directions of each avalanche problem are shown at `standard` and `full`, but other slopes can be dangerous too; 22 of the 46 regions get a warning only at level 4 or 5, and no level does not mean no danger. Read the whole bulletin at varsom.no before you go. In Switzerland the level is SLF's, also for a whole region: read the whole bulletin at slf.ch. The Swiss plateau, Basel and the northern Jura have no level, and in summer there is mostly no bulletin; neither means that there is no danger. In Austria the level is that of the state's own service, for Tyrol, Carinthia, Salzburg, Styria, Upper Austria and Lower Austria. Vorarlberg's bulletin is not read, because no licence was found for it, and the answer there says so. In Italy the level is that of the area's own service in the Alps: South Tyrol, Trentino, Piedmont, Aosta Valley, Lombardy, Veneto and Friuli Venezia Giulia. There is a level every day in winter there, so such a place has no all-clear then. The Apennines and Sicily have no level here, because no licence was found for the bulletins of Meteomont, and AINEVA's bulletin for Marche is not read, because its names do not fit the outlines of its regions. For a place there one line says that there is no level and links to Meteomont. Read the whole bulletin before you go: the link is in each answer. No other country has an avalanche level here, Liechtenstein included.

NVE's landslide warnings on the mainland start at yellow level and cover today and the next two days, and a landslide can also happen without a warning.

When MeteoAlarm's list for Norway cannot be read, the answer comes from MET Norway and NVE, flood warnings included, and never has an all-clear.

### Malta

Malta gets no all-clear, because its feed has not been seen to hold a warning.

### Flood warnings in England

The Environment Agency flood warnings added for a point in England are different from the other European warnings: the Environment Agency matches them to flood areas within 1 km of the point.

### Canada

Canadian alerts use a real bbox query with polygon-backed features.

### Warnings matched to the point

**Indonesian, Mexican, Brazilian, Argentine, Thai, Colombian, Saudi Arabian and New Zealand alerts are matched by the alert's own polygon**, and **Japanese alerts by JMA warning area**, so the answer is about the requested point — finer than Europe's country-level matching.

In the eight countries matched by polygon, a warning drawn within 5 km of the point, but not over it, is listed too. It has a block of its own, marked as beside the point, and the answer has no ✅. The drawn areas are rough: a severe thunderstorm warning that names Wellington City left out its centre by about 2 km. Japan has no such margin.

In Tierra del Fuego, a warning that names the place is shown even when it draws another one. A few remote places, such as Fernando de Noronha, Tierra del Fuego, Isla del Coco and Sable Island, get no ✅ when nothing is listed for them, because this server has not seen that the national source serves them (full list in the [tool reference](./TOOLS.md)).

- Mexican alert text is Spanish, shown as SMN-CONAGUA published it. SMN-CONAGUA draws only parts of the states it names, so a Mexican point outside every drawing gets no ✅ while a warning is in force, and each warning drawn neither over it nor within 5 km is listed in one line with its event, severity and states as published.
- Brazilian alert text is Portuguese, shown as INMET published it, with no translation.
- Argentine alert text is Spanish, shown as SMN published it.
- Thai alerts show TMD's English text.
- Colombian alerts show IDEAM's English text.
- A New Zealand polygon that crosses 180° longitude is matched correctly, and so is one within 5 km of the point on the other side of that line.

### Japan

Japan resolves to one of the 143 areas JMA itself publishes warnings for; a point outside all of them, or one whose area is missing from the office's own bulletin, says so rather than reporting an all-clear. Only JMA's general bulletin of warnings (VPWW53) is read, not the separate one for each hazard that JMA also publishes since May 2026. The level Urgent Warning comes from the texts of the general one.

### Malaysia

MET Malaysia publishes **one warning list for the whole country**. Its areas stand in the text only, so the list is not compared with your point: every Malaysian place gets every warning, and you read the text to see which districts are meant.

**There is never a ✅.** The list can be incomplete, so a warning can be missing. When there is no warning in force in it, the answer says so and gives the address of MET Malaysia's own site. Earthquake, tsunami and river flood warnings are not in it, and it has no severity field.

- An end at midnight counts to the end of that day, because MET Malaysia uses midnight for a whole day.
- A warning that is over by its own time, or that MET Malaysia has ended as a whole, stands in a line of its own with its text and is not counted. When its text gives a later end than the list, it stays a warning until then.
- Sea warnings can have breaks between their periods. During a break the answer gives the next start.

### India

**Indian alerts are matched to your location by the area that SACHET draws**, which it publishes in a separate file for each alert. A warning whose drawing covers your point comes first. A drawing over 2 MB (often those for Uttar Pradesh or Punjab, up to 12 MB) is used only to find that a warning covers your point: when it does not, the warning stays listed at country level and the answer says so. A warning whose drawing cannot be loaded is listed at country level too, with a note that it may not affect your exact location. Before December 2026 SACHET refused most requests for these files, and it can do so again.

### Warnings listed for the whole country

**Warnings for the Philippines, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, the Dominican Republic and Algeria are also listed for the whole country**, with the same note, because the areas their feeds draw can leave out places that the warnings name. The areas drawn for Libya, Tanzania, Cameroon and Egypt were not measured, so they are not trusted either.

In every country in this list except the Philippines, the Solomon Islands and Algeria, read the description to see which places are meant: the area line can be vague or wrong. In Ecuador, read both: several warnings can carry the same description. A Paraguayan warning may not name its place at all, because the place is only on the publisher's own map.

Warnings are in Spanish for Costa Rica, Ecuador, Panama, Paraguay and the Dominican Republic and in Arabic for Libya, shown as published with no translation. The Algerian service sends each warning in French, English and Arabic, and its English text is shown.

Six countries send each language through a feed of its own: the Turks and Caicos Islands (English, Haitian Creole and Spanish), Qatar, Bahrain and Egypt (English and Arabic), Tanzania (English and Swahili) and Cameroon (French and English). The server reads every feed, and a feed that could not be read is named. In Qatar, Tanzania, Cameroon and Egypt each message is listed on its own, so one warning can appear once in each language.

The Philippines, the Solomon Islands, Cameroon, Egypt, the Dominican Republic and Algeria never get a ✅: only flood advisories and tropical cyclone warnings have been seen in PAGASA's list, the Solomon Islands service does not put every warning into its feed (its own site: https://met.gov.sb/), Cameroon ends some warnings hours before their own text does, Egypt sends few warnings through its feeds, INDOMET's list for the Dominican Republic holds only its recent messages, 50 at most, almost all about floods and heavy rain, and the Algerian list could not be compared with the weather office's own warning map (https://ametvigilance.meteo.dz). When more Dominican or Algerian warnings are in force than an answer shows, it names the areas of the rest.

These countries never get a ✅ either:

- **Costa Rica:** IMN does not put every warning into its feed, or puts it there hours later. Its own list: https://www.imn.ac.cr/web/imn/avisos-meteorologicos
- **Madagascar:** Météo Madagascar has a separate alert system for cyclones, and its feed held no message when cyclone Gezani struck in February 2026. Its own page: https://www.meteomadagascar.mg/vigilance/
- **Botswana:** the service has left warnings out of its feed before (floods of February 2025). Its own site: https://www.meteo.gov.bw
- **Panama:** IMHPA has sent a real warning through its feed marked as a test (rain and storms, 17 to 20 September 2026). Its own site: https://www.imhpa.gob.pa
- **Turks and Caicos Islands:** a warning ended in the feed two days before its own text did (October 2026). The government's site: https://www.gov.tc/
- **Belize:** the service often renews a warning in its feed only after the earlier one has ended. Its own site: https://nms.gov.bz/
- **Bahrain:** the service has sent messages with the text of a usual warning through its feeds marked as tests. Its own site: https://www.bahrainweather.gov.bh/
- **Thailand** (matched by area): only heavy rain warnings have been seen in TMD's list, so a warning of strong wind, high waves or storms can be missing. Its own site: https://www.tmd.go.th
- **Qatar:** press headlines of March, May and July 2026 name warnings of strong wind and high seas that were not in its feeds. The department's own site: https://www.qweather.gov.qa
- **Tanzania:** press reports name advisories of heavy rain for late December 2026 that were not in its feeds. Its own page: https://www.meteo.go.tz/pages/severe-weather-alerts
- **Libya:** a message about strong wind and high waves (29 November 2026) stood in its feed only marked as a test. No site of the service was found.

### Messages marked as a test

National weather services mark some messages in their CAP feeds as a test. They are not listed as warnings. Some of them were real warnings (Panama, September 2026), so in every country with a national CAP feed, one that would be in force now is named in a line, and the answer is then no all-clear. India and Argentina were not looked at for such messages; the same rule holds there.

### Warnings whose area cannot be loaded

Any alert whose geometry cannot be loaded is always listed rather than dropped — never silently treated as "not near you".

### Google Weather alerts (optional key)

Outside the US, Canada, Europe, India, the Philippines, Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia, New Zealand, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, the Dominican Republic, Algeria, Malaysia, and Japan, alerts need an optional [`GOOGLE_WEATHER_API_KEY`](./CONFIGURATION.md#optional-api-keys); without one `get_alerts` says plainly that the region isn't covered rather than guessing.

With a key, Google aggregates official national feeds for roughly 45 more territories — Australia among them, with [Google's coverage page](https://developers.google.com/maps/documentation/weather/coverage) as the authoritative list.

Matching is by **provider polygon**, so coverage alignment may not be exact and an empty answer means "no alerts found", not a guarantee of coverage; the output says so both ways. Alert text appears in the publisher's source language.

**The US, Canada, Europe, India, the Philippines, Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia, New Zealand, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, the Dominican Republic, Algeria, Malaysia, and Japan never contact Google** — those authorities stay first choice, key or no key — unless the country of the point is not known and the point is outside the US and NWS territory boxes; then Google answers with no ✅ and says the national services were not checked.

The overseas places of France, the Netherlands and Norway are another exception, except Svalbard and Jan Mayen: Google is asked there too, with no ✅.

The Dominican Republic is the last exception: INDOMET's warnings need no key, and with a key Google is asked at the same time and its list is shown below INDOMET's, because neither list is complete. Neither gives a ✅.

Near Canadian waters (41–84° N, 141–52° W) Environment Canada's marine warnings are read as well and follow Google's answer, and the note says instead that the country is unknown and Google's list may be incomplete.

A key failure surfaces loudly rather than degrading to a possibly-false all-clear.

## Historical weather

### Reanalysis data

Historical data older than 7 days comes from reanalysis models (9–25km grid), not direct station observations. The newest values are from a weather model and can still change. The exceptions are the station sections at the end of an answer: the official daily station record in the US, the measured daily values of SMHI in Sweden, MeteoSwiss in Switzerland, DWD in Germany, GeoSphere Austria in Austria, RMI in Belgium, CHMI in Czechia, FMI in Finland, DMI in Denmark and Greenland, ARSO in Slovenia, the Estonian Environment Agency in Estonia, Environment and Climate Change Canada (ECCC) in Canada and the Japan Meteorological Agency (JMA) in Japan, and the measured rain of the Environment Agency in England (see below).

### Measured values in Sweden

The measured Swedish values on historical weather come from **stations, not the requested point**. The high and low come from one SMHI station within 25 km, and precipitation from its own nearest one.

The days are not local calendar days: the high and low cover the 24 hours to 18:00 UTC, and precipitation covers the 24 hours from 06:00 UTC (07:00 UTC in some old data).

Almost every recent temperature has a dagger (†), SMHI's mark for a value that is suspect or aggregated, such as recent data that is not checked yet. `no value` is a day with no usable value, not zero.

The section comes after all the hourly blocks, covers the whole range whatever `limit` is, and has daily rows for ranges up to 31 days. It is left out silently when no station has enough days, when SMHI is slow or cannot be reached, or when the server cannot confirm that the place is in Sweden, so its absence says nothing about the weather.

### Measured values in Switzerland

The measured Swiss values on historical weather also come from **stations, not the requested point**. A MeteoSwiss station is used only within 25 km of the point and within 200 m of its elevation, so a mountain village can have no section. The high and low come from one station, and precipitation from its own nearest one.

The days are not local calendar days: the high and low cover the 24 hours of the date in UTC, and precipitation covers the 24 hours from 06:00 UTC. Values from the last two months may not be checked yet.

**Early in a year, days of the year before can be missing.** MeteoSwiss takes them into its history files only later (on 18 February in 2026). Until then the server looks for them in the file of recent values. On 1 January 2027 that file still held all of 2026, but it starts again in the new year. From then until the rewrite such days read `no value`, or the range has no section. `no value` is a day with no usable value, not zero.

The section comes after all the hourly blocks, covers the whole range whatever `limit` is, and has daily rows for ranges up to 31 days. It is left out silently when no station qualifies, when MeteoSwiss is slow or cannot be reached, or when the server cannot confirm that the place is in Switzerland, so its absence says nothing about the weather.

### Measured values in Germany

The measured German values on historical weather also come from **stations, not the requested point**. A station of the Deutscher Wetterdienst (DWD) is used only within 25 km of the point and within 200 m of its elevation, so a mountain village can have no section. The high and low come from one station, and precipitation from its own nearest one. The server tries three stations for each, because some on DWD's list measure only wind or have no file for the dates.

The days are not local calendar days. Today the high and low cover the 24 hours of the date in UTC, and precipitation covers the 24 hours from 06:00 UTC. In earlier years the days ended at other hours (at Berlin-Tempelhof until 31 March 2001); the section names the hours that DWD's file gives for the station and the dates.

`trace` means that the station noted precipitation with an amount of 0.0 mm. `no value` is a day with no usable value, not zero. The section says from which day on the values come from DWD's recent file, whose check is not completed.

**In the weeks before DWD rewrites its checked files (in June in 2026), some days of the January before may be in neither of its files.** They read `no value`, or the range has no section.

The section comes after all the hourly blocks, covers the whole range whatever `limit` is, and has daily rows for ranges up to 31 days. It is left out silently when no station qualifies, when DWD is slow or cannot be reached, or when the server cannot confirm that the place is in Germany, so its absence says nothing about the weather.

### Measured values in Austria

The measured Austrian values on historical weather come from **stations of GeoSphere Austria, not the requested point**, with the same limits of 25 km and 200 m. A summit has a section only when a station stands near its height, as on the Sonnblick.

The days are not local calendar days: the high and low cover the 24 hours to 18:00 UTC on the date, and precipitation covers the 24 hours from 06:00 UTC. Values before 2003 may cover other hours, and the section says so.

`trace` means less than 0.1 mm. `no value` is a day with no usable value, not zero. The section says when a shown value has not been checked by a person yet.

It is left out silently in the same cases as the German one. GeoSphere Austria is slow at times; a second call about half a minute later can then show the section.

### Measured values in Belgium

The measured Belgian values on historical weather come from **stations of the Royal Meteorological Institute of Belgium (RMI), not the requested point**, with the same limits of 25 km and 200 m. RMI publishes 14 stations, with values from 27 February 2000 on. Brussels, Antwerp, Ghent, Bruges and Namur have one near enough; Liège, Charleroi, Mons and Bastogne have none, so there is no section there.

The days are not local calendar days: all values cover the 24 hours of the date in UTC. The high and low are the highest and lowest 10-minute averages. `trace` is an amount that rounds to zero in your unit. The section says when a shown value is not validated yet, and for a range that starts before this year, that a station may have stood elsewhere.

**A blocked gauge can read 0 for days while it rains everywhere else.** When a station reads exactly 0 on 7 or more days in a row, and at least 9 other stations had 0.1 mm or more on at least 5 of them, those days read `no value`, not zero. This is a limit of this project. A shorter run of wrong zeros is not found, and before about mid-2004 there were too few stations for this test.

It is left out silently in the same cases as the German one.

### Measured values in Czechia

The measured Czech values on historical weather come from **stations of the Czech Hydrometeorological Institute (CHMI) and its partners, not the requested point**, with the same limits of 25 km and 200 m. How far back the values go depends on the station: the Klementinum in Prague covers every year of this tool, others start later.

The days are not local calendar days: the high and low cover the 24 hours to 20:00 UTC on the date, and precipitation covers the 24 hours from 06:00 UTC. A dagger (†) marks a value that CHMI estimated and did not measure. `trace` means too little to measure. `no value` is a day with no usable value, not zero.

**CHMI's values come one to two days late,** so yesterday normally reads `no value`, and for some hours the day before can too.

**The server reads at most eight files for a section.** This year's values are in one file for each month, so a range with more than eight months of this year has no section, and neither has one that begins in an earlier year and goes on for more than five months of this one. In January and February, last year is in the month files too, until CHMI renews its files of past years. A month whose file CHMI has already replaced by then reads `no value`, or the range has no section.

It is left out silently in the same cases as the German one.

### Measured values in Finland

The measured Finnish values on historical weather come from **stations of the Finnish Meteorological Institute (FMI), not the requested point**, with the same limits of 25 km and 200 m. Åland is included. The high and low come from one station, and precipitation from its own nearest one that also measures temperature. Some places, such as Ivalo, have no such station, so the section has no precipitation there. For some years, for example 2010, this is so in many towns, such as Oulu and Vaasa.

**Values go back to 1940 in few places.** For that year only Helsinki and Sodankylä have a station with temperatures. In the early 1960s most of the larger towns have one. Only stations that still work are used, so Tampere, Jyväskylä and Lahti, for example, have a section for recent years only.

The days are not local calendar days: the high and low cover the 24 hours to 18:00 UTC on the date, and precipitation covers the 24 hours from 06:00 UTC. So yesterday's precipitation arrives after 06:00 UTC, and until then it reads `no value`.

`trace` means less than 0.1 mm. FMI explains this mark, and the one for a day with no precipitation, on its present data. They were compared with a second file for July 1958 to June 1959 and for ten days of June 1995. The section says so when it shows such a day from before 1 July 1958. The hours that the section names were compared for 2026 only.

**A dry day needs a temperature beside it.** FMI's stations that measure only rain have the mark for "no precipitation" on some wet days too, so they are not used.

### Measured values in Denmark and Greenland

The measured Danish and Greenlandic values on historical weather come from **stations of the Danish Meteorological Institute (DMI), not the requested point**, with the same limits of 25 km and 200 m.

**A value is shown only when the station's own hourly measurements confirm it.** DMI replaces missing and wrong daily values with estimates, mostly from other stations, and does not mark them. One station had a daily high for every day of 2025 and not one hourly measurement in that year. So the server reads the hourly measurements too. A daily value is shown when they cover every hour of the day and give the same number, and otherwise the day reads `no value`. In four samples of Danish months this kept 86 to 90 of 100 values. A station with less than 80 % of the days left gives way to the next one.

**One known gap at New Year.** DMI's data lacks one hour of almost every station, the one that ends at 00:00 UTC on 1 January 2026. So 1 January 2026 in Denmark and 31 December 2025 in Greenland read `no value`, and a short range around them can have no section.

In Denmark a day is the calendar day in Danish time. In Greenland it runs from 06:00 UTC to 06:00 UTC on the next day. Values go back to about 2011 in Denmark. In Greenland about 15 stations go back to 2006, and precipitation is rare before 2010.

**The Faroe Islands have no section.** DMI says that a day there runs from 06:00 UTC too, but in 2025 the precipitation of Tórshavn was the sum from 00:00 to 24:00 UTC. The hours of a value would then be stated wrongly.

### Measured values in Slovenia

The measured Slovenian values on historical weather come from **stations of the Slovenian Environment Agency (ARSO), not the requested point**, with the same limits of 25 km and 200 m. Where an observer's station and an automatic one stand at the same place, the observer's station is used first. The two can differ: in Ljubljana the automatic gauge measured 5 % less precipitation in 2024.

The days are not local calendar days: the high and low cover the 24 hours to about 20:00 UTC on the date, and precipitation covers the 24 hours to 06:00 UTC on the date. The high and low of the last two days are usually still missing, and some stations send their values only once a month.

Values go back to 1961 in the larger towns, and to 1955 in Ljubljana and Maribor. ARSO's list names stations for older years too, but the two that we tried for 1940 had no values.

**ARSO has no mark for a trace.** An amount too small to measure cannot be told from a dry day, so both read `0.0 mm`.

The values are from the archive on ARSO's website. It has no documented interface for programs, so it can change without notice, and the section would then be absent.

It is left out silently in the same cases as the German one.

### Measured values in Canada

The measured Canadian values on historical weather come from **climate stations in the archive of Environment and Climate Change Canada (ECCC), not the requested point**, with the same limits of 25 km and 200 m. Some of the stations belong to other operators. Much of the country has no station within 25 km: about 1,000 stations sent values in December 2026.

**Close to the US border, plain coordinates give no section.** Without a country code the server asks only in an area that lies wholly inside Canada, so that a place in the US never causes a request. Windsor, Sarnia, Niagara Falls, Sault Ste. Marie and Cornwall are outside it; Toronto, Vancouver, Victoria, Hamilton, Kingston and Thunder Bay are inside. A city name or a saved place that carries the country code `CA` has the section everywhere in Canada.

**The hours of a day depend on the station.** At stations that work around the clock, ECCC's day runs from 06:00 UTC on the date to 06:00 UTC on the next day, since 1 July 1961. The section gives these hours only for automatic and airport stations with an hourly record over the days shown. At other stations an observer read the instruments once or twice a day, and the section says that the hours are not known.

**A wet day must not read as dry.** ECCC sends the amount 0 with a mark for days on which it rained or snowed but the amount is uncertain, and one sum for several days with another mark. Both read `no value`, and a line counts them. Automatic airport stations are not used for precipitation: in 4 of 38 cases in our check they gave 0 while the four nearest gauges all had 1 mm or more. The same happened in 8 of 645 cases at the other stations, so a `0.0 mm` is not proof of a dry day.

Values go back to 1940 where a station has them, which is as far as the tool goes. Yesterday's values usually arrive in the course of the next day. Several stations at one place, or a station whose number changed, are never joined, so a range around such a change can have no section.

It is left out silently in the same cases as the German one.

### Measured values in Estonia

The measured Estonian values on historical weather come from **stations of the Estonian Environment Agency (Keskkonnaagentuur), not the requested point**, with the same limits of 25 km and 200 m. There are 25 stations, so some places have none in reach.

**The section starts with 1 May 2009.** Each value covers 18:00 UTC on the day before to 18:00 UTC on the date. The agency does not state these hours. We compared the daily values with its hourly ones: in five whole months between 2013 and 2026, every high and low was that of these hours, and so was every amount that we compared at Pakri from May 2009 on. From 2005 to April 2009 the amounts covered 06:00 to 06:00 UTC, at all stations. A range that starts before 1 May 2009 has no section, because the hours would then be stated wrongly.

**Recent amounts can change.** On 7 December 2026 the agency published many amounts of November again. Its data then has two values for one day, and this server shows the later one, which agrees with the hourly measurements. The agency's web page still showed the first one on 30 December.

**The agency has no mark for a trace.** An amount too small to measure cannot be told from a dry day, so both read `0.0 mm`.

It is left out silently in the same cases as the German one.

### Measured values in Japan

The measured Japanese values on historical weather come from **stations of the Japan Meteorological Agency (JMA), not the requested point**, with the same limits of 25 km and 200 m. The server's list has 1,349 stations: 158 main ones, and the automatic stations of the AMeDAS network, of which many measure precipitation alone. Each value covers 00:00 to 24:00 Japan time on the date.

**The dates up to yesterday must lie in three calendar months at most.** JMA offers these values as one web page for each station and month, and no other source goes back more than a week. To keep the load small, the server asks for six pages at most for one answer, one a second. A longer range has no section: ask for a part of it.

**Main stations start on 1 January 1991, the others on 1 January 2010.** Precipitation of 1990 and earlier can cover other hours of the day. The AMeDAS stations took their high and low from hourly readings until 2002 and from 10-minute ones after that; the last of them changed to today's way in October 2009.

**A zero does not mean the same everywhere.** A main station tells a dry day (`0.0 mm`) from one with less than 0.5 mm (`trace`). An AMeDAS station has one mark for both, so a zero there can be a day with a few drops. The answer then says so.

**Some stations moved.** The page of a station does not say it. The server's own list, made on 30 December 2026 from JMA's station history, holds the places with their dates. A station that moved 0.5 km or more within your dates is not used. A move or a new station after that day is not in the list until it is made again.

It is left out silently in the same cases as the German one.

### Measured rain in England

The measured rain in England on historical weather comes from **one rain gauge, not the requested point**. It is there only when the range includes today or yesterday, and only from a gauge within 10 km. It covers the 24 hours up to the gauge's newest reading, not a calendar day. **It is not the total for the dates you asked for**, and it can differ from the model's figures above it.

A blocked or frozen gauge can read too low or zero, and snow is not measured well. The section is left out silently when none of the nearest three gauges has enough readings, when the Environment Agency is slow or cannot be reached, or when the server cannot confirm the country, so its absence does not mean that it was dry. When the Agency is slow, a second call about half a minute later normally has it.

## Air quality, smoke and pollen

### Singapore: PSI and PM2.5

The Singapore air quality section on `get_air_quality` is **measured for five regions, not for the requested point**. The server does not choose a region for you, because the positions NEA publishes are map labels and not boundaries. The PSI covers 24 hours and the PM2.5 covers one hour. The PSI is Singapore's own index, with NEA's own words, and cannot be compared with the US or European AQI in the same answer, which comes from a model.

Readings over 2 hours old are not shown. A column or the whole section is left out silently when data.gov.sg cannot be reached or the server cannot confirm that the place is in Singapore, so its absence says nothing about the air quality. `get_weather_summary` does not include it.

### US smoke forecast

The US smoke forecast on `get_air_quality` is **a model value, not a measurement**. It is smoke from fires only, from one run of NOAA's RAP model, and the amounts can be wrong by a factor of two or more. A fire that started after the run is not in it.

The section appears only from 5 μg/m³, this project's own limit, and is left out silently below that, outside the model's area, when the run is more than 30 hours old and when the source cannot be reached. So **its absence does not mean clean air**. `get_weather_summary` does not include it. For measured smoke see [fire.airnow.gov](https://fire.airnow.gov/).

### Wildfire smoke in Europe

The line for wildfire smoke in the PM10 on `get_air_quality` is **a model value for Europe, not a measurement**. It comes from the CAMS model, which also covers Turkey and the north of Africa, for the current hour and a grid cell of about 11 km. It appears only when the model gives an amount above 0, so **a missing line does not mean that there is no smoke**. `get_weather_summary` shows it too.

### Pollen

Pollen is **Europe-only without a key**: it rides the CAMS European model on the air-quality endpoint, which returns real grains/m³ in Europe and nothing anywhere else. An optional [`GOOGLE_POLLEN_API_KEY`](./CONFIGURATION.md#optional-api-keys) fills the gap for 65+ countries including the US, as a grass/tree/weed Universal Pollen Index (0–5) rather than per-species counts. Europe keeps the richer keyless data and never contacts Google.

## Marine conditions

### Not for navigation

Marine data has limited coastal accuracy and is **not suitable for navigation**.

### Rip current risk (US)

The rip current risk on `get_marine_conditions` is **the National Weather Service's word for a zone, not for one beach**, and **no line is not a low risk**. Low is not safe, and a day not listed is not a low risk. On 2026-12-21 only 13 NWS offices published the word, and none of them in Hawaii, northern and central California or the Pacific Northwest.

A point at the water's edge can show nothing, because the NWS counts some points on the sand as sea: use the name of the town or a point a little inland.

The line is left out silently when there is no current text or the request fails. The sea-state line below it is about waves only. Check the flags and ask the lifeguards, and use `get_alerts` for statements in force.

### Wave buoys (Australia)

The Australian wave buoy on `get_marine_conditions` is **one buoy's reading, not the sea state at the requested point**. It can be up to 50 km away and in different water, for example inside a bay. The data is not quality controlled, and a reading can be up to 6 hours old; its age is always shown.

Many buoys go silent for days: on 2026-12-12 only 21 of about 78 had reported in the last 6 hours, and Melbourne and Perth had none to show. Bureau of Meteorology buoys are left out. When no buoy qualifies, the part is left out, and that says nothing about the sea.

### Tide gauges (France)

The sea level on `get_marine_conditions` comes from one tide gauge within 25 km, for mainland France, Corsica, Monaco, New Caledonia, French Polynesia, Wallis and Futuna, Réunion, Mayotte, Guadeloupe, Martinique, Saint-Martin, French Guiana, and Saint-Pierre and Miquelon. It is **a raw value that nobody has checked**, up to 3 hours old. It counts from the gauge's chart zero, so it is **not a water depth**, and it is no tide prediction and no flood warning.

Gauges are often silent: on 2027-01-01 those of Le Havre (Shom's own), Fort-de-France and Cannes sent nothing. A gauge whose zero Shom does not know, such as Hiva Oa in the Marquesas, is not shown. When no gauge qualifies, the part is left out, and that says nothing about the sea.

## Rivers

### Modeled rivers

Outside the US, Great Britain and Canada, the main river answer is **modeled** discharge (near the US, a NOAA gauge in range is shown instead), not observed, and has no official flood-stage thresholds — levels are shown relative to recent history and the forecast ensemble. A bed that was dry for 31 days and has water in the model's forecast is named, but a flash flood in a small valley can be missing from the model. The ~5km model grid means the reported channel may be a few km from the requested point; the output says so when it is.

### Canada: station readings

Canadian river readings come from ECCC hydrometric stations and are **observed but unbanded**: ECCC publishes no flood thresholds, so the output shows no flood category and points to the provincial river forecast centre. Each level is a height above the station's own datum, not a water depth, and the output says so.

### England: the highest level on record

The highest level on record at an English river gauge is **a past high, not a flood level**: flooding can start well below it. It is shown for the nearest 5 gauges only, beside the typical range, and it is left out when the Agency's own numbers contradict it.

### Germany: measured gauges

The measured river gauges for Germany cover **federal waterways only**, within 25 km, so many rivers and places have none. The readings are raw data that WSV has not checked. A level is a height above the gauge's zero point or above sea level, not a water depth, and no flood level is given. The gauges can be on a different river from the modeled answer above them. The section is left out silently when PEGELONLINE cannot be reached, or when a country lookup is needed and fails, so its absence says nothing about the river.

### France: measured gauges

The measured river gauges for France come from the 40 stations nearest to the place, within 25 km. Guadeloupe, Martinique, French Guiana, Réunion and Mayotte are included, but stations there can be silent for days. The readings are raw data. A level is counted from the station's own zero, which at some stations is sea level; it is not a water depth, and levels at two stations cannot be compared. No flood level is given.

A reading over 6 hours old, or one that the publisher marks as doubtful, is not shown. In a flood a gauge is more often doubtful. The section is left out silently when Hub'Eau cannot be reached or is slow, or when a country lookup is needed and fails, so its absence says nothing about the river. When Hub'Eau is slow, a second call about half a minute later normally has it.

For flood warnings on the main monitored rivers of mainland France, see [Vigicrues](https://www.vigicrues.gouv.fr/); in the overseas departments, ask the local services.

### Sweden: measured flow

The measured river flow for Sweden comes from about 150 stations of SMHI, the Swedish Meteorological and Hydrological Institute, within 25 km of the place. Many places have none: of 24 towns tried on 27 December 2026, 16 had a station in range, and Gothenburg, Umeå, Luleå, Östersund, Karlstad, Sundsvall, Gävle and Falun had none. SMHI names the station and the main basin, not the river. Many stations are on small streams, so read the size of the area that drains to the station. Only discharge is given: no water level and no flood level.

A reading over 6 hours old, or one that SMHI marks in another way than the ones known to this server, is not shown. The section is left out silently when SMHI cannot be reached or is slow, or when a country lookup is needed and fails, so its absence says nothing about the river.

For flood warnings in Sweden, use [get_alerts](TOOLS.md#3-get_alerts) or [SMHI](https://www.smhi.se/).

### Czechia: measured gauges

The measured river gauges for Czechia come from about 550 stations in the list of the Czech Hydrometeorological Institute (ČHMÚ), within 25 km of the place. The section shows one station for each of the nearest rivers. The values are raw and not validated, and **a single one can be badly wrong**, so the lowest and the highest value of the last hour stand beside a reading when they differ. A level is counted from the station's own zero: it is not a water depth, it can be below zero, and levels at two stations cannot be compared. No flood level is given.

A reading over 6 hours old, or one that the institute marks as influenced (for example by ice), is not shown. The section is left out silently when the service cannot be reached or is slow, or when a country lookup is needed and fails, so its absence says nothing about the river.

For flood warnings in Czechia, use [get_alerts](TOOLS.md#3-get_alerts) or the institute's [flood service](https://hydro.chmi.cz/hpps/).

### Switzerland: measured rivers and lakes

The measured gauges for Switzerland come from about 235 stations of the Federal Office for the Environment (FOEN) on rivers, canals and lakes, within 25 km of the place. The section shows one station for each of the nearest waters. A river station shows the discharge only, because at some of them the published level is not the one on FOEN's own pages; one with no discharge to show is left out. A lake shows its level: the height of the water surface above sea level, not a depth. The values are raw 10-minute means, and dams and power stations can change them within minutes, so the lowest and the highest value of the last hour stand beside a reading when they differ. No flood level is given. A few places have no station in range, Zermatt for example.

FOEN publishes these values late: they were about 1 to 2 hours old when this was written. A reading over 6 hours old is not shown. The section is left out silently when the service cannot be reached or is slow, or when a country lookup is needed and fails, so its absence says nothing about the river. The service often needs longer than the server waits; a second call a few seconds later normally has the section.

For flood warnings in Switzerland, use [get_alerts](TOOLS.md#3-get_alerts) or FOEN's [hydrological data and forecasts](https://www.hydrodaten.admin.ch/).

### Latvia: measured water levels

The measured levels for Latvia come from about 74 stations of the Latvian Environment, Geology and Meteorology Centre (LVĢMC), within 25 km of the place. Each value is the mean of one hour. LVĢMC names the station, not the river: a station can stand on a river, on a lake, at a dam, or where the sea moves the level. A level is counted from the station's own zero: it is not a water depth, it can be below zero, and levels at two stations cannot be compared. No discharge and no flood level is given.

A reading over 6 hours old is not shown. The section is left out silently when the portal cannot be reached or is slow, or when a country lookup is needed and fails, so its absence says nothing about the river.

For flood warnings in Latvia, use [get_alerts](TOOLS.md#3-get_alerts).

## Wildfires

### Satellite detections outside the US

Non-US wildfire results are **satellite heat detections, not managed incidents** — no fire names, sizes, or containment percentages exist in the data, detections can include industrial heat sources or agricultural burns, and a clear result is not an all-clear (cloud cover hides fires; small or new fires evade detection). The output frames all of this explicitly.

Keyless data covers the last 24 hours; an optional free [`FIRMS_MAP_KEY`](https://firms.modaps.eosdis.nasa.gov/api/map_key/) unlocks targeted queries and up to 5 days of detection history (`day_range`).

### Fire danger forecast (EFFIS)

The EFFIS fire danger section on `get_wildfire_info` is a **forecast of fire weather for a grid cell of about 8 km, not a report of fires**. A Low class does not mean that nothing is burning, and it can appear under a detected fire nearby. EFFIS publishes no value for some cells, and for some cells only at some times of year; the section then says so and gives no class. It is left out silently when EFFIS cannot be reached, so its absence says nothing about the fire danger. `get_weather_summary` does not include it.

## Lightning

Lightning coverage varies by region (community-operated detector network). In a quiet region the answer often reads `⚪ UNKNOWN (NO RECENT DATA)`, sometimes for days, because the server cannot tell a quiet sky from a silent feed until a strike comes in from some area it watches.

## Request limits

Open-Meteo's fair-use limit is 10,000 requests/day; the built-in cache makes this hard to hit in normal use.
