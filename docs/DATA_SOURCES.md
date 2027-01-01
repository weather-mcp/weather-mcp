# Data sources

Every public source that the server reads, what it provides and where. All free, all public, no authentication required. The licence is named where the source sets one that asks for it. [SECURITY.md](../SECURITY.md#what-leaves-your-machine-and-what-stays-on-it) lists what is sent to each source. The credits for data under a licence are also in the [README](../README.md#license), which is part of the npm package.

Two optional services of Google need a key of your own and are not in these tables: the Pollen API and the Weather API (alerts only). See [Optional API keys](./CONFIGURATION.md#optional-api-keys).

## Worldwide models and place names

| Source | Provides | Coverage |
|--------|----------|----------|
| [Open-Meteo](https://open-meteo.com/) | Global forecasts, historical data (1940+), air quality, marine (waves, currents, modelled sea level and sea surface temperature; includes Copernicus Marine Service information), geocoding, climate normals, fire-weather inputs, seasonal outlooks (ECMWF SEAS5), reference evapotranspiration (ET0), soil temperature and moisture; terrain heights at Dutch and Norwegian weather stations (the `get_current_conditions` measured section) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); values are rounded and units converted | Global |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) through [Nominatim](https://nominatim.org/) | Place names for `city_name`, `search_location` and `save_location`, and the country of a point — © OpenStreetMap contributors, [ODbL](https://opendatacommons.org/licenses/odbl/) | Global |
| [U.S. Census Bureau Geocoder](https://geocoding.geo.census.gov/) | Place names and addresses, and the county of a point for the drought lines | United States |
| [MET Norway](https://api.met.no/weatherapi/locationforecast/2.0/documentation) | Global forecasts, used only when Open-Meteo fails transiently, or when NOAA or Open-Meteo has not answered a forecast by the last seconds of the call (about a nine-day horizon, daily only) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Global |
| [MET Norway Nowcast](https://api.met.no/weatherapi/nowcast/2.0/documentation) | Precipitation rate from radar every 5 minutes for almost two hours, for `get_forecast` with `granularity: "minutely"` on `auto`; the coordinates are sent with 4 decimals — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Norway, Sweden, Finland and Denmark, where a radar reaches |
| [GeoNames](https://www.geonames.org/) cities500 | Time zones of border towns, simplified (a table in the package; no request is made) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Checked against [timezone-boundary-builder](https://github.com/evansiroky/timezone-boundary-builder) ([ODbL](https://opendatacommons.org/licenses/odbl/)) | Global |

## Forecasts and observations: United States

| Source | Provides | Coverage |
|--------|----------|----------|
| [NOAA Weather API](https://www.weather.gov/documentation/services-web-api) | US forecasts, current conditions, alerts, fire weather, and the daily rip current risk from surf zone forecasts (`get_marine_conditions`) | US |
| [NOAA Storm Prediction Center](https://www.spc.noaa.gov/) | Day 1–3 categorical convective outlooks (the `get_forecast` SPC line) and daily preliminary storm reports (the `get_historical_weather` section) | Contiguous US (reports: all US) |
| [NOAA Climate Prediction Center](https://www.cpc.ncep.noaa.gov/) | ENSO status and synopsis; the 6-10 and 8-14 day temperature and precipitation outlooks (the `get_forecast` CPC section); the monthly and seasonal drought outlook maps (the drought outlook line of `get_current_conditions` with `include_fire_weather`) | ENSO: global context; outlooks: contiguous US, Alaska, Hawaii; drought outlooks: 50 states and Puerto Rico, with gaps on some coasts |
| [NWS smoke forecast](https://mapservices.weather.noaa.gov/raster/rest/services/air_quality/ndgd_smoke_sfc_1hr_avg_time/ImageServer) | Hourly smoke from fires about 8 m above the ground, from NOAA's RAP model (the `get_air_quality` smoke section) — public domain | Contiguous US, Alaska, Hawaii |
| [RCC ACIS](https://www.rcc-acis.org/) | NCEI 1991-2020 daily station normals (normal high, low and, where the station publishes it, precipitation), daily record high/low temperatures, and observed daily station data (high, low, precipitation, snowfall, snow depth; the `get_historical_weather` section) | US |
| [US Drought Monitor](https://droughtmonitor.unl.edu/) (NDMC–UNL, USDA, NOAA) | Weekly county drought categories (the `include_fire_weather` drought line) | US counties and county-equivalents |
| [USDA NRCS SNOTEL](https://www.nrcs.usda.gov/wps/portal/wcc/home/) | Measured snow water equivalent, snow depth and the site's median at the nearest automated mountain site (the get_current_conditions snowpack section) | Western US and Alaska |

## Forecasts and observations: other countries

| Source | Provides | Coverage |
|--------|----------|----------|
| [ECCC surface weather observations](https://api.weather.gc.ca/collections/swob-realtime) | Hourly measured temperature, humidity, wind and precipitation at the nearest ECCC station (the `get_current_conditions` Canadian station section) — [ECCC Data Server End-use Licence](https://eccc-msc.github.io/open-data/en/licence/) | Canada |
| [ECCC city page weather](https://api.weather.gc.ca/collections/citypageweather-realtime) | Environment Canada's own worded forecast for the nearest city or named place, for up to 7 days (the `get_forecast` Environment Canada section; ECCC marks this collection experimental) — [ECCC Data Server End-use Licence](https://eccc-msc.github.io/open-data/en/licence/) | Canada |
| [ECCC Air Quality Health Index](https://api.weather.gc.ca/collections/aqhi-stations) | Observed AQHI and the public period forecast for the nearest AQHI community (the `get_air_quality` AQHI section) — ECCC Data Server End-use Licence | Canada |
| [MET Malaysia](https://developer.data.gov.my/realtime-api/weather) via data.gov.my | Official district forecast: morning, afternoon and night, low and high, for up to 7 days (the `get_forecast` Malaysian section; the warnings are under [Official warnings](#official-warnings)) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). District boundaries from the Department of Statistics Malaysia (DOSM), simplified — [DOSM Open Data License](https://github.com/dosm-malaysia/data-open/blob/main/LICENSE.md) | Malaysia |
| [NEA](https://www.nea.gov.sg/) via [data.gov.sg](https://data.gov.sg/) | Measured heat stress (WBGT) with NEA's own level, 5-minute rain, air temperature and relative humidity at the nearest stations (the `get_current_conditions` Singapore section); the 24-hour PSI and one-hour PM2.5 for five regions (the `get_air_quality` Singapore section); the two-hour forecast by named area (the `get_forecast` Singapore section) — [Singapore Open Data Licence 1.0](https://data.gov.sg/open-data-licence) | Singapore |
| [SMHI](https://www.smhi.se/) open data | Measured daily high, low and precipitation at the nearest SMHI stations (the `get_historical_weather` Swedish station section); the values of the last full hour at one station near the point (the `get_current_conditions` measured section) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Sweden |
| [MeteoSwiss](https://opendatadocs.meteoswiss.ch/) open data | Measured daily high, low and precipitation at nearby MeteoSwiss automatic stations (the `get_historical_weather` Swiss station section); the 10-minute values at one station near the point (the `get_current_conditions` measured section, raw values) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Switzerland |
| [Finnish Meteorological Institute open data](https://en.ilmatieteenlaitos.fi/open-data) | Measured temperature, humidity, wind and hourly precipitation at one station near the point (the `get_current_conditions` measured section) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Finland |
| [Danish Meteorological Institute open data](https://www.dmi.dk/frie-data) | The same section, from DMI's `metObs` observations (raw values) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Denmark, Greenland, Faroe Islands |
| [GeoSphere Austria klima-v2-1d](https://data.hub.geosphere.at/dataset/klima-v2-1d) | Measured daily high, low and precipitation at nearby stations (the `get_historical_weather` Austrian station section), [DOI 10.60669/gs6w-jd70](https://doi.org/10.60669/gs6w-jd70) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Austria |
| [Deutscher Wetterdienst daily station values](https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/daily/kl/) | Measured daily high, low and precipitation at nearby stations (the `get_historical_weather` German station section; the check of about the last 500 days is not complete) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Germany |
| [Royal Meteorological Institute of Belgium (RMI) daily station values](https://opendata.meteo.be/) | Measured daily high, low and precipitation at nearby stations (the `get_historical_weather` Belgian station section), from the layer `aws_1day`. The server asks for the whole country and sends no coordinate — RMI's own terms; credit: `Royal Meteorological Institute of Belgium (RMI), the official source of the raw data` | Belgium |
| [Czech Hydrometeorological Institute daily station values](https://opendata.chmi.cz/meteorology/climate/) | Measured daily high, low and precipitation at nearby stations (the `get_historical_weather` Czech station section; some values are estimated, some stations belong to partners). No coordinate is sent, only station numbers and months — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Czechia |
| [Finnish Meteorological Institute daily station values](https://en.ilmatieteenlaitos.fi/open-data) | Measured daily high, low and precipitation at nearby stations (the `get_historical_weather` Finnish station section), from the stored query `fmi::observations::weather::daily::multipointcoverage`. No coordinate of a place is sent, only station numbers, dates and one fixed box around the country — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Finland |
| [Danish Meteorological Institute daily station values](https://www.dmi.dk/frie-data) | Measured daily high, low and precipitation at nearby stations (the `get_historical_weather` Danish and Greenlandic station section), from `climateData`, shown only where the station's hourly `metObs` measurements confirm them. No coordinate is sent, only station numbers and dates — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Denmark, Greenland |
| [Slovenian Environment Agency (ARSO) archive](https://meteo.arso.gov.si/met/sl/archive/) | Measured daily high, low and precipitation at nearby stations (the `get_historical_weather` Slovenian station section). No coordinate is sent, only station numbers and dates — ARSO's own terms; credit: `Vir: Agencija Republike Slovenije za okolje` | Slovenia |
| [ECCC climate data (MSC GeoMet)](https://api.weather.gc.ca/collections/climate-daily) | Measured daily high, low and precipitation at nearby climate stations (the `get_historical_weather` Canadian station section). No coordinate is sent, only a station number and dates — [ECCC Data Server End-use Licence](https://eccc-msc.github.io/open-data/en/licence/) | Canada (close to the US border not for plain coordinates) |
| [Estonian Environment Agency (Keskkonnaagentuur) daily station values](https://keskkonnaportaal.ee/et/avaandmed/kliimaandmestik) | Measured daily high, low and precipitation at nearby stations (the `get_historical_weather` Estonian station section), from the table `f_kliima_paev`. No coordinate is sent, only station codes, years and months — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Estonia |
| [JMA past weather search](https://www.data.jma.go.jp/stats/etrn/index.php) | Measured daily high, low and precipitation at nearby stations (the `get_historical_weather` Japanese station section), from one page for each station and month. No coordinate is sent, only the numbers of a station and its area, a year and a month — [Public Data License (Version 1.0)](https://www.jma.go.jp/jma/en/copyright.html) | Japan |
| [GeoSphere Austria data hub](https://data.hub.geosphere.at/) | The measured section of `get_current_conditions`, from the 10-minute station data `tawes-v1-10min` (raw values) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Austria |
| [Deutscher Wetterdienst open data](https://opendata.dwd.de/climate_environment/CDC/) | The measured section of `get_current_conditions`, from the 10-minute station values of DWD's Climate Data Center (quality check not complete) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Germany |
| [Slovenian Environment Agency (ARSO)](https://meteo.arso.gov.si/) | The same section, from the latest values of ARSO's automatic stations. No coordinate is sent, only the number of one or two stations — ARSO's own terms; credit: `Vir: Agencija Republike Slovenije za okolje` | Slovenia |
| [Czech Hydrometeorological Institute open data](https://opendata.chmi.cz/) | The same section, from the 10-minute station values (quality check not complete; some stations belong to partners). No coordinate is sent, only the number of one or two stations — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Czechia |
| Latvian Environment, Geology and Meteorology Centre (LVĢMC) via [data.gov.lv](https://data.gov.lv/) | The same section, from the hourly station values (basic check only; the wind is the average of an hour). The server asks for the whole country and sends no coordinate — [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | Latvia |
| [Royal Meteorological Institute of Belgium (RMI) open data](https://opendata.meteo.be/) | The same section, from the 10-minute values of the automatic stations (not validated yet). The server asks for the whole country and sends no coordinate — RMI's own terms; credit: `Royal Meteorological Institute of Belgium (RMI), the official source of the raw data` | Belgium |
| Royal Netherlands Meteorological Institute (KNMI) via [EUMETNET MeteoGate](https://meteogate.eu/) | The same section: temperature and humidity (no quality check stated). No coordinate of yours is sent, only the number of one or two stations — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Netherlands (the European part) |
| Norwegian Meteorological Institute (MET Norway) via [EUMETNET MeteoGate](https://meteogate.eu/) | The same section: temperature, humidity and 10-minute precipitation (no quality check stated). No coordinate of yours is sent, only the number of one or two stations — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Norway and Svalbard |
| [Autonomous Province of Bolzano – South Tyrol, Agency for Civil Protection](https://data.civis.bz.it/de/dataset/misure-meteo-e-idrografiche) | The same section: temperature and humidity (raw values, not validated). The server asks for the whole province and sends no coordinate and no station number — [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | South Tyrol, and places in Belluno and Lombardy within 25 km of one of its stations |
| [Autonomous Province of Trento, Meteotrentino](https://dati.trentino.it/dataset/dati-recenti-delle-stazioni-meteo) | The same section: temperature and humidity (raw values, not validated). The server asks for the station list and then for one station by its number, two at most, and sends no coordinate — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Trentino, and places in Italy south of 46° N within 25 km of one of its stations |
| National weather services of 48 countries via the [WMO Information System (WIS2)](https://community.wmo.int/en/activity-areas/wis), from the Global Replay of Environment and Climate Change Canada (`wis2-grep.weather.gc.ca`) | The station reports of `get_current_conditions`: temperature, humidity or dew point, and wind, from the latest SYNOP report (not checked by this server). The request holds a box of about 26 km around the coordinates, rounded to 2 decimal places — WMO core data: free and with no conditions on use | [48 countries](./TOOLS.md#station-reports-in-48-more-countries) |

## Official warnings

| Source | Provides | Coverage |
|--------|----------|----------|
| [EUMETNET MeteoAlarm](https://meteoalarm.org/) | Official national weather warnings (38 European countries) | Europe |
| [MET Norway MetAlerts](https://api.met.no/weatherapi/metalerts/2.0/documentation) | Official weather warnings — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Norway: alone in Svalbard, on Jan Mayen and in the sea around them, beside MeteoAlarm on the mainland |
| [NVE Varsom](https://api.nve.no/) | Landslide warnings (mainland Norway only), flood warnings (there too, only when MeteoAlarm's list cannot be read) and avalanche danger levels by region — [NLOD, compatible with CC BY 3.0](https://creativecommons.org/licenses/by/3.0/no/deed.no) | Mainland Norway and Svalbard |
| [SLF avalanche bulletin](https://www.slf.ch/en/avalanche-bulletin-and-snow-situation/) (WSL Institute for Snow and Avalanche Research SLF, https://www.slf.ch) | Avalanche danger levels by region; no key; one file for the whole country, kept for up to 15 minutes because SLF asks for little load — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Switzerland |
| [Avalanche bulletins of Austria and Italy](https://avalanche.report) (`avalanche.report` for Tyrol, Carinthia, South Tyrol and Trentino; `static.at-0N.lawinen-warnung.eu` for Lower Austria, Upper Austria, Salzburg and Styria; [AINEVA](https://bollettini-en.aineva.it), `bollettini.aineva.it`, for Piedmont, Aosta Valley, Lombardy, Veneto and Friuli Venezia Giulia) | Avalanche danger levels by region; no key; one file for each area, and from AINEVA a second one in the evening, kept for 5 minutes. Each answer has the credit that the service asks for — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Six Austrian states, the Italian Alps |
| [EAWS avalanche regions](https://regions.avalanches.org) | The outlines and names of the avalanche regions there, stored in the package, so nothing is asked — [CC0 1.0](https://gitlab.com/eaws/eaws-regions) | Austria, the Italian Alps |
| [MSC GeoMet](https://api.weather.gc.ca/) | Environment and Climate Change Canada weather alerts and marine warnings, and a simplified copy of its public forecast zones | Canada and nearby waters |
| [JMA](https://www.jma.go.jp/bosai/warning/) | Official Japanese weather warnings from the disaster-prevention XML feed, matched by class10 warning area — Government Standard Terms of Use; attribution `出典：気象庁ホームページ` | Japan |
| [NDMA SACHET](https://sachet.ndma.gov.in/) | Official Indian warnings (CAP; matched to your point by the drawn area, which is a separate file for each alert; at country level when that file cannot be loaded) — public domain | India |
| [PAGASA](https://publicalert.pagasa.dost.gov.ph/) | Official Philippine warnings (CAP, matched at country level; the warnings themselves come from `src.panahon.gov.ph`, whose server sends the wrong intermediate certificate, so this package has the right one for that address) — CC BY 4.0 | Philippines |
| [BMKG](https://www.bmkg.go.id/) | Official Indonesian nowcast warnings (CAP, inline polygons) — attribution required: shown as `Sumber: BMKG` with a link to the warning index and the access date | Indonesia |
| [SMN-CONAGUA](https://smn.conagua.gob.mx/) | Official Mexican warnings (CAP, inline polygons; Spanish text shown as published) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Mexico |
| [INMET](https://portal.inmet.gov.br/) | Official Brazilian warnings (CAP, inline polygons; Portuguese text shown as published) — reproduction permitted with the source cited | Brazil |
| [SMN](https://www.smn.gob.ar/) | Official Argentine warnings (CAP, inline polygons; Spanish text shown as published) — CC BY 4.0 | Argentina |
| [TMD](https://www.tmd.go.th/en) | Official Thai warnings (CAP, inline polygons; English text shown as published) — public domain | Thailand |
| [IDEAM](https://www.ideam.gov.co/) | Official Colombian warnings (CAP, inline polygons; English text shown as published) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Colombia |
| [NCM](https://www.ncm.gov.sa/) | Official Saudi Arabian warnings (CAP, inline polygons; English text shown as published) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Saudi Arabia |
| [MetService](https://www.metservice.com/) | Official New Zealand warnings (CAP, inline polygons) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | New Zealand |
| Solomon Islands Meteorological Service | Official Solomon Islands warnings (CAP; listed at country level) — public domain | Solomon Islands |
| TCI Emergency Alerts | Official Turks and Caicos warnings (CAP; listed at country level; its English, Haitian Creole and Spanish feeds, text shown as published) — public domain | Turks and Caicos Islands |
| Botswana Department of Meteorological Services | Official Botswana warnings (CAP; listed at country level) — public domain | Botswana |
| National Meteorological Service of Belize | Official Belize warnings (CAP; listed at country level) — public domain | Belize |
| Météo Madagascar | Official Madagascar warnings (CAP; listed at country level) — public domain | Madagascar |
| NiMet (Nigerian Meteorological Agency) | Official Nigerian warnings (CAP; listed at country level) — public domain | Nigeria |
| IMN (Instituto Meteorológico Nacional) | Official Costa Rican warnings (CAP; listed at country level; Spanish text shown as published) — public domain | Costa Rica |
| INAMHI (Instituto Nacional de Meteorología e Hidrología) | Official Ecuadorian warnings (CAP; listed at country level; Spanish text shown as published) — public domain | Ecuador |
| IMHPA (Instituto de Meteorología e Hidrología de Panamá) | Official Panamanian warnings (CAP; listed at country level; Spanish text shown as published) — public domain | Panama |
| DMH-DINAC (Dirección de Meteorología e Hidrología) | Official Paraguayan warnings (CAP; listed at country level; Spanish text shown as published) — public domain | Paraguay |
| Libyan National Meteorological Center | Official Libyan warnings (CAP; listed at country level; Arabic text shown as published) — public domain | Libya |
| Qatar Civil Aviation Authority | Official Qatari warnings (CAP; listed at country level; its English and Arabic feeds are both read, shown as published) — public domain | Qatar |
| Bahrain Meteorological Directorate | Official Bahraini warnings (CAP; listed at country level; its English and Arabic feeds are both read, shown as published) — public domain | Bahrain |
| Tanzania Meteorological Authority | Official Tanzanian warnings (CAP; listed at country level; its English and Swahili feeds are both read, shown as published) — public domain | Tanzania |
| Cameroon National Meteorology Department | Official Cameroonian warnings (CAP; listed at country level; its French and English feeds are both read, shown as published; some warnings end there hours before their own text does, so an empty list is never shown as an all-clear) — public domain | Cameroon |
| Egyptian Meteorological Authority | Official Egyptian warnings (CAP; listed at country level; its English and Arabic feeds are both read, shown as published; the authority sends few warnings through them, so an empty list is never shown as an all-clear) — public domain | Egypt |
| INDOMET (Instituto Dominicano de Meteorología) | Official warnings of the Dominican Republic (CAP; listed at country level; Spanish, shown as published; the list holds only recent messages, 50 at most, almost all about floods and heavy rain, so an empty list is never shown as an all-clear) — public domain | Dominican Republic |
| [MET Malaysia](https://developer.data.gov.my/realtime-api/weather) via data.gov.my | Official Malaysian warnings (one national list, shown for the whole country; English, with the Malay text at `full`; the list can be incomplete, so an empty one is never shown as an all-clear) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Malaysia |
| [Office National de la Météorologie](https://ametvigilance.meteo.dz) | Official Algerian warnings (CAP; listed at country level; English text shown as published; the list could not be compared with the weather office's own warning map, so an empty list is never shown as an all-clear) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Algeria |

## Rivers, coasts and sea

| Source | Provides | Coverage |
|--------|----------|----------|
| [NOAA NWPS](https://water.noaa.gov/) | River levels, streamflow, flood stages | US |
| [Environment Agency](https://environment.data.gov.uk/flood-monitoring/doc/reference) | Observed river levels from the real-time gauge network, with published typical ranges and the highest level on record; measured rain in the last 24 hours at a nearby gauge (the `get_historical_weather` rain section for England); flood warnings and alerts in force at a point (England) — [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) | Great Britain |
| [ECCC real-time hydrometric data](https://api.weather.gc.ca/collections/hydrometric-realtime) | Observed water level and discharge at ECCC hydrometric stations (river, lake and coastal; readings only, no flood thresholds) — ECCC Data Server End-use Licence | Canada |
| [PEGELONLINE](https://www.pegelonline.wsv.de/) (WSV) | Measured water level, discharge and water temperature at river and canal gauges (the `get_river_conditions` section for Germany; raw data not checked by WSV, no flood levels) — Data licence Germany Zero 2.0 | Germany (federal waterways) |
| [Hub'Eau Hydrométrie](https://hubeau.eaufrance.fr/page/api-hydrometrie) (PHyC, Service central Vigicrues and the station operators) | Measured water level and discharge at river stations (the `get_river_conditions` section for France; raw data, no flood levels) — Licence Ouverte (Etalab) | France, with Guadeloupe, Martinique, French Guiana, Réunion and Mayotte |
| [SMHI](https://www.smhi.se/) hydrological observations | Measured discharge every 15 minutes at SMHI stations (the `get_river_conditions` section for Sweden; a value can be wrong, for example when there is ice; no flood levels) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Sweden |
| [CHMI](https://opendata.chmi.cz/) (ČHMÚ) hydrological data | Measured water level and discharge at river stations (the `get_river_conditions` section for Czechia; raw values, a single one can be badly wrong; no flood levels, and the forecasts in the same files are not shown) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Czechia |
| [Federal Office for the Environment FOEN (BAFU), "Hydrologische Beobachtungen"](https://data.bafu.admin.ch/dataproduct-water-observations) | Measured water level and discharge at river and lake stations, as 10-minute means (the `get_river_conditions` section for Switzerland; raw values, no flood levels). Free use; author, title and link must be named. The server loads the same data at most every 10 minutes (after a good answer, for each running server), as FOEN asks | Switzerland |
| Latvian Environment, Geology and Meteorology Centre (LVĢMC) via [data.gov.lv](https://data.gov.lv/) | Measured water level at hydrological stations, as hourly means (the `get_river_conditions` section for Latvia; basic check only, no flood levels) — [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | Latvia |
| [NOAA CO-OPS Tides & Currents](https://tidesandcurrents.noaa.gov/) | High and low tide predictions, the current observed water level and observed water temperature (the `get_marine_conditions` observed section) | US coasts and Great Lakes |
| [NOAA NDBC](https://www.ndbc.noaa.gov/) | Latest buoy and coastal-station observations: waves, wind, water and air temperature, pressure (the `get_marine_conditions` observed section) | Mainly US waters |
| [IMOS / AODN](https://catalogue-imos.aodn.org.au/geonetwork/srv/api/records/b299cdcd-3dee-48aa-abdd-e0fcdbb9cadc) | Measured significant wave height, peak period and direction at Australian wave buoys (the `get_marine_conditions` observed section; near real time, not quality controlled; Bureau of Meteorology buoys left out) — CC BY 4.0 | Australia (coastal buoys) |

## Wildfires

| Source | Provides | Coverage |
|--------|----------|----------|
| [NIFC WFIGS](https://data-nifc.opendata.arcgis.com/) | Active wildfire perimeters and incidents | US |
| [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/) | Satellite fire detections (VIIRS, near real-time) | Global |
| [Copernicus EFFIS](https://forest-fire.emergency.copernicus.eu/) | Fire Weather Index forecast and danger class for today and the next two days (the `get_wildfire_info` fire danger section) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Europe, North Africa and much of the Middle East |

## Imagery and lightning

| Source | Provides | Coverage |
|--------|----------|----------|
| [RainViewer](https://www.rainviewer.com/api.html) | Precipitation radar imagery | Partial: only where it receives a weather radar, so not the open ocean and hardly any polar region |
| [NASA GIBS](https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api) | GOES GeoColor and Himawari-9 infrared satellite imagery; base map and outlines for composited maps | Americas, East Asia, Australia, Pacific (satellite), Global (base map) |
| [Blitzortung.org](https://www.blitzortung.org/) | Community lightning detection network | Global |

## Aviation and space weather

| Source | Provides | Coverage |
|--------|----------|----------|
| [NOAA Aviation Weather Center](https://aviationweather.gov/data/api/) | METAR airport observations, TAFs, SIGMETs, G-AIRMETs and pilot reports | Global (G-AIRMETs: contiguous US) |
| [NOAA SWPC](https://www.swpc.noaa.gov/) | Planetary Kp, NOAA space weather scales, watches and warnings and the OVATION aurora nowcast (get_space_weather) | Global |

## Fair use

Open-Meteo allows 10,000 requests/day for non-commercial use; caching keeps typical AI usage far below that. Please respect the upstream providers' fair-use terms.

## Credits in the answers

Composited maps (`get_weather_imagery` with `composite: true`) carry the acknowledgment NASA requests for GIBS imagery, alongside the RainViewer radar credit or the satellite credit (NOAA GOES, or Himawari-9 from the Japan Meteorological Agency via NASA GIBS):

> Imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS).

The `get_wildfire_info` fire danger section carries the EFFIS credit. The Fire Weather Index values are rounded to one decimal:

> Source: European Forest Fire Information System (EFFIS), Copernicus Emergency Management Service, © European Union, CC BY 4.0.
