# open-meteo-agriculture fixtures

Live captures, saved byte-for-byte (no reformatting), over https (port 443), 2026-12-07.

Forecast bodies (the `getAgriculturalForecast` request; no unit parameters):

```
D=temperature_2m_max,temperature_2m_min,et0_fao_evapotranspiration,precipitation_sum
H=soil_temperature_0cm,soil_temperature_6cm,soil_temperature_18cm,soil_temperature_54cm,soil_moisture_0_to_1cm,soil_moisture_1_to_3cm,soil_moisture_3_to_9cm,soil_moisture_9_to_27cm,soil_moisture_27_to_81cm
curl -sS --fail "https://api.open-meteo.com/v1/forecast?latitude=LAT&longitude=LON&models=icon_seamless&forecast_days=7&timezone=auto&daily=$D&hourly=$H" -o NAME.json
```

| File | LAT, LON | Notes |
|---|---|---|
| `iowa.json` | 41.6, -93.6 | 7 days, 168 hours, no nulls, real moisture |
| `atlantic.json` | 35, -40 | every soil-moisture sample exactly 0 (water or ice), no nulls |
| `sao-paulo.json` | -23.55, -46.63 | no null tail on 2026-12-07 (the 2 trailing nulls seen on 2026-12-06 did not recur); tests use a synthetic null tail |

Archive body: `iowa-archive.json`, the request `OpenMeteoService.buildHistoricalParams(41.6, -93.6,
'2026-09-07', '2026-12-06', false, METRIC_PREFERENCES)` builds (daily, 90 days before yesterday to
yesterday):

```
curl -sS --fail "https://archive-api.open-meteo.com/v1/archive?latitude=41.6&longitude=-93.6&start_date=2026-09-07&end_date=2026-12-06&temperature_unit=celsius&wind_speed_unit=kmh&precipitation_unit=mm&timezone=auto&daily=temperature_2m_max,temperature_2m_min,temperature_2m_mean,apparent_temperature_max,apparent_temperature_min,precipitation_sum,rain_sum,snowfall_sum,precipitation_hours,weather_code,wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant,snow_depth_max" -o iowa-archive.json
```

**Not captured on 2026-12-07:** the archive host answered HTTP 429 "Daily API request limit exceeded" to every attempt (T1 and again in T3, one try each). `iowa-archive.json` is absent. The archive unit tests in `tests/unit/openmeteo-agriculture.test.ts` build a **synthetic** body in the real archive shape (`latitude`, `longitude`, `generationtime_ms`, `utc_offset_seconds`, `timezone`, `timezone_abbreviation`, `elevation`, `daily_units`, `daily`) instead. To replace it with a real capture, re-run the command above on a day the limit has reset.
