# Reaching into the past — Berlin 1945, Chicago today, Washington's January snow, New York since 1950

The historical archive goes back to 1940, worldwide. And for US locations, current conditions can be framed against 30-year climate normals and all-time records for the date, and a past week comes with the nearest station's official daily record, and a climate trend says how a place has changed since 1950.

> **You:** What was the weather in Berlin during the Potsdam Conference (July 17 – August 2, 1945)?

**Claude Code answered** (using `get_historical_weather`):

<!-- answer -->
The conference opened as a heat spell broke. From the reanalysis archive (daily summaries, Berlin 52.55°N 13.41°E):

- **The day before delegates convened (July 16), Berlin hit 30°C.** Then the weather turned: opening day, **July 17, was cool and wet: high 21°C with 27.1 mm of rain**, and July 18 brought another 8.1 mm.
- Most of the conference ran **mild and unsettled**: highs mostly 20–26°C, with brief warm spikes to 28°C on July 22 and 27, and a cool, damp stretch in the final week (highs 18–21°C from July 28 to August 1).
- **The closing day, August 2, was mild and gray: high 23°C, low 13°C, with light drizzle.**

So the famous photographs of Truman, Churchill/Attlee, and Stalin were taken in distinctly un-summery Berlin weather — a real cool-down from the 30°C just before it began.
<!-- /answer -->

<!-- capture:berlin-1945 -->
<details>
<summary>🔍 Tool call & raw server output — <code>get_historical_weather</code></summary>

**Call:**

```js
get_historical_weather({
  latitude: 52.52,
  longitude: 13.405,
  start_date: "1945-07-16",
  end_date: "1945-08-17",
  units: "metric"
})
```

**The server returned** (verbatim — this is exactly what the MCP client receives):

````markdown
# Historical Weather Data (Daily Summaries)

- **Period:** 1945-07-16 to 1945-08-17
- **Location:** 52.5483°N, 13.4078°E (37m elevation)
- **Number of days:** 33
- **Degree days (base 18°C, from daily high and low):** 20 heating · 40 cooling over 33 days
- **Strongest gust:** 63 km/h, Jul 29, 1945 (model value for the grid cell, not a measured peak)
- **Snow on the ground:** no value for these dates
- **Data source:** Open-Meteo Historical Weather API (Reanalysis)
- **Timezone:** Europe/Berlin

## Jul 16, 1945
- **High Temperature:** 30°C
- **Low Temperature:** 20°C
- **Average Temperature:** 25°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.30 mm
- **Max Wind Speed:** 15 km/h
- **Max Wind Gust:** 29 km/h

## Jul 17, 1945
- **High Temperature:** 23°C
- **Low Temperature:** 18°C
- **Average Temperature:** 19°C
- **Conditions:** Moderate rain
- **Precipitation:** 25.20 mm
- **Max Wind Speed:** 19 km/h
- **Max Wind Gust:** 34 km/h

## Jul 18, 1945
- **High Temperature:** 21°C
- **Low Temperature:** 16°C
- **Average Temperature:** 19°C
- **Conditions:** Slight rain
- **Precipitation:** 10.60 mm
- **Max Wind Speed:** 20 km/h
- **Max Wind Gust:** 34 km/h

## Jul 19, 1945
- **High Temperature:** 26°C
- **Low Temperature:** 17°C
- **Average Temperature:** 21°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.50 mm
- **Max Wind Speed:** 15 km/h
- **Max Wind Gust:** 30 km/h

## Jul 20, 1945
- **High Temperature:** 24°C
- **Low Temperature:** 17°C
- **Average Temperature:** 21°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.20 mm
- **Max Wind Speed:** 17 km/h
- **Max Wind Gust:** 44 km/h

## Jul 21, 1945
- **High Temperature:** 24°C
- **Low Temperature:** 17°C
- **Average Temperature:** 20°C
- **Conditions:** Overcast
- **Precipitation:** 0.00 mm
- **Max Wind Speed:** 25 km/h
- **Max Wind Gust:** 48 km/h

## Jul 22, 1945
- **High Temperature:** 28°C
- **Low Temperature:** 17°C
- **Average Temperature:** 22°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.30 mm
- **Max Wind Speed:** 25 km/h
- **Max Wind Gust:** 51 km/h

## Jul 23, 1945
- **High Temperature:** 20°C
- **Low Temperature:** 16°C
- **Average Temperature:** 18°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.70 mm
- **Max Wind Speed:** 31 km/h
- **Max Wind Gust:** 59 km/h

## Jul 24, 1945
- **High Temperature:** 22°C
- **Low Temperature:** 16°C
- **Average Temperature:** 19°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.40 mm
- **Max Wind Speed:** 23 km/h
- **Max Wind Gust:** 45 km/h

## Jul 25, 1945
- **High Temperature:** 20°C
- **Low Temperature:** 13°C
- **Average Temperature:** 17°C
- **Conditions:** Mainly clear
- **Precipitation:** 0.00 mm
- **Max Wind Speed:** 14 km/h
- **Max Wind Gust:** 30 km/h

## Jul 26, 1945
- **High Temperature:** 24°C
- **Low Temperature:** 11°C
- **Average Temperature:** 18°C
- **Conditions:** Partly cloudy
- **Precipitation:** 0.00 mm
- **Max Wind Speed:** 11 km/h
- **Max Wind Gust:** 24 km/h

## Jul 27, 1945
- **High Temperature:** 28°C
- **Low Temperature:** 18°C
- **Average Temperature:** 22°C
- **Conditions:** Moderate rain
- **Precipitation:** 9.30 mm
- **Max Wind Speed:** 20 km/h
- **Max Wind Gust:** 45 km/h

## Jul 28, 1945
- **High Temperature:** 21°C
- **Low Temperature:** 14°C
- **Average Temperature:** 19°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.10 mm
- **Max Wind Speed:** 20 km/h
- **Max Wind Gust:** 41 km/h

## Jul 29, 1945
- **High Temperature:** 18°C
- **Low Temperature:** 14°C
- **Average Temperature:** 16°C
- **Conditions:** Moderate drizzle
- **Precipitation:** 1.90 mm
- **Max Wind Speed:** 34 km/h
- **Max Wind Gust:** 63 km/h

## Jul 30, 1945
- **High Temperature:** 20°C
- **Low Temperature:** 14°C
- **Average Temperature:** 17°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.70 mm
- **Max Wind Speed:** 34 km/h
- **Max Wind Gust:** 61 km/h

## Jul 31, 1945
- **High Temperature:** 18°C
- **Low Temperature:** 13°C
- **Average Temperature:** 16°C
- **Conditions:** Moderate drizzle
- **Precipitation:** 0.90 mm
- **Max Wind Speed:** 29 km/h
- **Max Wind Gust:** 54 km/h

## Aug 1, 1945
- **High Temperature:** 20°C
- **Low Temperature:** 14°C
- **Average Temperature:** 17°C
- **Conditions:** Moderate drizzle
- **Precipitation:** 2.40 mm
- **Max Wind Speed:** 21 km/h
- **Max Wind Gust:** 41 km/h

## Aug 2, 1945
- **High Temperature:** 23°C
- **Low Temperature:** 13°C
- **Average Temperature:** 18°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.20 mm
- **Max Wind Speed:** 18 km/h
- **Max Wind Gust:** 41 km/h

## Aug 3, 1945
- **High Temperature:** 19°C
- **Low Temperature:** 14°C
- **Average Temperature:** 17°C
- **Conditions:** Moderate drizzle
- **Precipitation:** 2.60 mm
- **Max Wind Speed:** 20 km/h
- **Max Wind Gust:** 36 km/h

## Aug 4, 1945
- **High Temperature:** 22°C
- **Low Temperature:** 13°C
- **Average Temperature:** 18°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.90 mm
- **Max Wind Speed:** 11 km/h
- **Max Wind Gust:** 26 km/h

## Aug 5, 1945
- **High Temperature:** 22°C
- **Low Temperature:** 12°C
- **Average Temperature:** 18°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.70 mm
- **Max Wind Speed:** 8 km/h
- **Max Wind Gust:** 18 km/h

## Aug 6, 1945
- **High Temperature:** 25°C
- **Low Temperature:** 15°C
- **Average Temperature:** 20°C
- **Conditions:** Overcast
- **Precipitation:** 0.00 mm
- **Max Wind Speed:** 10 km/h
- **Max Wind Gust:** 19 km/h

## Aug 7, 1945
- **High Temperature:** 24°C
- **Low Temperature:** 17°C
- **Average Temperature:** 20°C
- **Conditions:** Slight rain
- **Precipitation:** 3.20 mm
- **Max Wind Speed:** 14 km/h
- **Max Wind Gust:** 30 km/h

## Aug 8, 1945
- **High Temperature:** 26°C
- **Low Temperature:** 17°C
- **Average Temperature:** 21°C
- **Conditions:** Moderate rain
- **Precipitation:** 18.30 mm
- **Max Wind Speed:** 17 km/h
- **Max Wind Gust:** 40 km/h

## Aug 9, 1945
- **High Temperature:** 25°C
- **Low Temperature:** 18°C
- **Average Temperature:** 21°C
- **Conditions:** Moderate rain
- **Precipitation:** 22.80 mm
- **Max Wind Speed:** 19 km/h
- **Max Wind Gust:** 37 km/h

## Aug 10, 1945
- **High Temperature:** 20°C
- **Low Temperature:** 15°C
- **Average Temperature:** 17°C
- **Conditions:** Moderate drizzle
- **Precipitation:** 6.20 mm
- **Max Wind Speed:** 25 km/h
- **Max Wind Gust:** 59 km/h

## Aug 11, 1945
- **High Temperature:** 17°C
- **Low Temperature:** 14°C
- **Average Temperature:** 15°C
- **Conditions:** Slight rain
- **Precipitation:** 14.40 mm
- **Max Wind Speed:** 25 km/h
- **Max Wind Gust:** 48 km/h

## Aug 12, 1945
- **High Temperature:** 20°C
- **Low Temperature:** 14°C
- **Average Temperature:** 16°C
- **Conditions:** Dense drizzle
- **Precipitation:** 9.30 mm
- **Max Wind Speed:** 15 km/h
- **Max Wind Gust:** 29 km/h

## Aug 13, 1945
- **High Temperature:** 20°C
- **Low Temperature:** 12°C
- **Average Temperature:** 16°C
- **Conditions:** Light drizzle
- **Precipitation:** 1.10 mm
- **Max Wind Speed:** 7 km/h
- **Max Wind Gust:** 15 km/h

## Aug 14, 1945
- **High Temperature:** 22°C
- **Low Temperature:** 14°C
- **Average Temperature:** 18°C
- **Conditions:** Light drizzle
- **Precipitation:** 1.00 mm
- **Max Wind Speed:** 9 km/h
- **Max Wind Gust:** 26 km/h

## Aug 15, 1945
- **High Temperature:** 22°C
- **Low Temperature:** 14°C
- **Average Temperature:** 18°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.30 mm
- **Max Wind Speed:** 20 km/h
- **Max Wind Gust:** 37 km/h

## Aug 16, 1945
- **High Temperature:** 21°C
- **Low Temperature:** 16°C
- **Average Temperature:** 18°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.70 mm
- **Max Wind Speed:** 20 km/h
- **Max Wind Gust:** 39 km/h

## Aug 17, 1945
- **High Temperature:** 19°C
- **Low Temperature:** 13°C
- **Average Temperature:** 16°C
- **Conditions:** Overcast
- **Precipitation:** 0.00 mm
- **Max Wind Speed:** 20 km/h
- **Max Wind Gust:** 39 km/h
````

</details>
<!-- /capture:berlin-1945 -->

> **You:** Is today's weather in Chicago normal for this time of year?

**Claude Code answered** (using `get_current_conditions` with `include_normals: true`):

<!-- answer-2 -->
Yes, it is **close to normal**. Chicago Midway reported **36°F** at 8:55 PM CST on December 7, clear, with 75% humidity. The normal for the date is a high of 39°F and a low of 28°F. Those normals are NCEI's official 1991-2020 figures for the Chicago Northerly Island station, 1.9 miles away. So an evening reading of 36°F sits between the normal low and the normal high, as it should.

For perspective, the books on this date go back to 1928: the **record high is 61°F (1946)** and the record low is -2°F (1936). Tonight is nowhere near either.
<!-- /answer-2 -->

<!-- capture:chicago-normals -->
<details>
<summary>🔍 Tool call & raw server output — <code>get_current_conditions</code></summary>

**Call:**

```js
get_current_conditions({
  latitude: 41.8781,
  longitude: -87.6298,
  include_normals: true
})
```

**The server returned** (verbatim — this is exactly what the MCP client receives):

````markdown
# Current Weather Conditions

- **Station:** https://api.weather.gov/stations/KMDW
- **Time:** Dec 24, 2026, 5:05 PM CST (58 minutes ago)

- **Conditions:** Light Snow
- **Temperature:** 25°F
- **Feels Like (Wind Chill):** 12°F
- **Dewpoint:** 14°F
- **Humidity:** 63%
- **Wind:** 16 mph from 250°
- **Pressure:** 29.74 inHg
- **Visibility:** 9.0 miles
- **Cloud Cover:** Few clouds at 2700ft, Overcast at 4100ft

## 📊 Climate Context

- **Normal High:** 34°F
- **Normal Low:** 23°F

*Climate normals based on 1991-2020 data*

*Source: NCEI 1991-2020 station normals via RCC ACIS*

**Normals station:** CHICAGO NORTHERLY ISLAND — 1.9 mi away, elevation 583ft

**Records for Dec 24:** High 58°F (2021) · Low -5°F (1951) — records since 1928

**Records station:** CHICAGO MIDWAY AP — 9.2 mi away

Records: NOAA Regional Climate Centers (ACIS)

---
*Data source: NOAA National Weather Service*
````

</details>
<!-- /capture:chicago-normals -->

## Washington, DC — the station's own record

> **You:** How much snow did Washington get in the first week of January 2025?

**Claude Code answered** (using `get_historical_weather`):

<!-- answer-3 -->
About **8 inches**, nearly all of it in one storm. The official daily record at Reagan National Airport, 3.3 miles from the point asked about near the White House, shows:

- **January 6: 7.2 inches of snow** (0.81 inches of precipitation), with 5 inches on the ground that day and 6 inches the next.
- A trace of snow on January 10, then **0.7 inches on January 11**.
- **Total for the week: 7.9 inches of snow plus a trace**, and 0.88 inches of liquid precipitation.

It stayed cold all week: no day got above 39°F, and the coldest low was 22°F on January 7, so the snow cover lasted. Reagan still had 4 inches on the ground on January 11.

The hourly figures above the station record come from a reanalysis model grid, not a station, and this call shows only the first 24 of them (`limit: 24`). For a "how much fell" question, the station record is the one to quote.
<!-- /answer-3 -->

<!-- capture:dc-observed -->
<details>
<summary>🔍 Tool call & raw server output — <code>get_historical_weather</code></summary>

**Call:**

```js
get_historical_weather({
  latitude: 38.8951,
  longitude: -77.0364,
  start_date: "2025-01-05",
  end_date: "2025-01-11",
  limit: 24
})
```

**The server returned** (verbatim — this is exactly what the MCP client receives):

````markdown
# Historical Weather Observations (Hourly)

- **Period:** 2025-01-05 to 2025-01-11
- **Location:** 38.9104°N, 77.0725°W (39ft elevation)
- **Number of observations:** 24 (of 168 available)
- **Rows cover:** Jan 5, 2025, 12:00 AM to Jan 5, 2025, 11:00 PM
- **Degree days (base 65°F, from daily high and low):** 277 heating · 0 cooling over 7 days
- **Strongest gust:** 36 mph, Jan 9, 2025, 10:00 AM (model value for the grid cell, not a measured peak)
- **Snow on the ground:** 0 to 6 in (model value for the grid cell, not a measured depth)
- **Data source:** Open-Meteo Historical Weather API (Reanalysis)

## Jan 5, 2025, 12:00 AM
- **Temperature:** 24°F
- **Feels Like:** 15°F
- **Conditions:** Clear sky
- **Wind:** 8 mph from 300°
- **Wind Gusts:** 20 mph
- **Humidity:** 58%
- **Pressure:** 30.19 inHg
- **Cloud Cover:** 3%

## Jan 5, 2025, 1:00 AM
- **Temperature:** 24°F
- **Feels Like:** 15°F
- **Conditions:** Clear sky
- **Wind:** 7 mph from 289°
- **Wind Gusts:** 17 mph
- **Humidity:** 60%
- **Pressure:** 30.19 inHg
- **Cloud Cover:** 2%

## Jan 5, 2025, 2:00 AM
- **Temperature:** 24°F
- **Feels Like:** 15°F
- **Conditions:** Clear sky
- **Wind:** 7 mph from 279°
- **Wind Gusts:** 15 mph
- **Humidity:** 60%
- **Pressure:** 30.19 inHg
- **Cloud Cover:** 0%

## Jan 5, 2025, 3:00 AM
- **Temperature:** 24°F
- **Feels Like:** 14°F
- **Conditions:** Clear sky
- **Wind:** 8 mph from 280°
- **Wind Gusts:** 16 mph
- **Humidity:** 59%
- **Pressure:** 30.20 inHg
- **Cloud Cover:** 0%

## Jan 5, 2025, 4:00 AM
- **Temperature:** 23°F
- **Feels Like:** 14°F
- **Conditions:** Clear sky
- **Wind:** 8 mph from 276°
- **Wind Gusts:** 16 mph
- **Humidity:** 58%
- **Pressure:** 30.21 inHg
- **Cloud Cover:** 0%

## Jan 5, 2025, 5:00 AM
- **Temperature:** 23°F
- **Feels Like:** 13°F
- **Conditions:** Clear sky
- **Wind:** 9 mph from 279°
- **Wind Gusts:** 19 mph
- **Humidity:** 57%
- **Pressure:** 30.22 inHg
- **Cloud Cover:** 0%

## Jan 5, 2025, 6:00 AM
- **Temperature:** 23°F
- **Feels Like:** 12°F
- **Conditions:** Clear sky
- **Wind:** 10 mph from 287°
- **Wind Gusts:** 20 mph
- **Humidity:** 53%
- **Pressure:** 30.22 inHg
- **Cloud Cover:** 13%

## Jan 5, 2025, 7:00 AM
- **Temperature:** 23°F
- **Feels Like:** 12°F
- **Conditions:** Mainly clear
- **Wind:** 10 mph from 293°
- **Wind Gusts:** 22 mph
- **Humidity:** 52%
- **Pressure:** 30.24 inHg
- **Cloud Cover:** 33%

## Jan 5, 2025, 8:00 AM
- **Temperature:** 24°F
- **Feels Like:** 14°F
- **Conditions:** Mainly clear
- **Wind:** 7 mph from 283°
- **Wind Gusts:** 18 mph
- **Humidity:** 49%
- **Pressure:** 30.24 inHg
- **Cloud Cover:** 33%

## Jan 5, 2025, 9:00 AM
- **Temperature:** 26°F
- **Feels Like:** 17°F
- **Conditions:** Clear sky
- **Wind:** 6 mph from 280°
- **Wind Gusts:** 14 mph
- **Humidity:** 46%
- **Pressure:** 30.25 inHg
- **Cloud Cover:** 10%

## Jan 5, 2025, 10:00 AM
- **Temperature:** 28°F
- **Feels Like:** 18°F
- **Conditions:** Mainly clear
- **Wind:** 9 mph from 286°
- **Wind Gusts:** 21 mph
- **Humidity:** 38%
- **Pressure:** 30.25 inHg
- **Cloud Cover:** 22%

## Jan 5, 2025, 11:00 AM
- **Temperature:** 29°F
- **Feels Like:** 19°F
- **Conditions:** Overcast
- **Wind:** 10 mph from 290°
- **Wind Gusts:** 24 mph
- **Humidity:** 35%
- **Pressure:** 30.25 inHg
- **Cloud Cover:** 88%

## Jan 5, 2025, 12:00 PM
- **Temperature:** 31°F
- **Feels Like:** 20°F
- **Conditions:** Overcast
- **Wind:** 11 mph from 289°
- **Wind Gusts:** 25 mph
- **Humidity:** 31%
- **Pressure:** 30.22 inHg
- **Cloud Cover:** 93%

## Jan 5, 2025, 1:00 PM
- **Temperature:** 32°F
- **Feels Like:** 21°F
- **Conditions:** Overcast
- **Wind:** 10 mph from 289°
- **Wind Gusts:** 25 mph
- **Humidity:** 28%
- **Pressure:** 30.19 inHg
- **Cloud Cover:** 94%

## Jan 5, 2025, 2:00 PM
- **Temperature:** 33°F
- **Feels Like:** 23°F
- **Conditions:** Overcast
- **Wind:** 10 mph from 305°
- **Wind Gusts:** 25 mph
- **Humidity:** 26%
- **Pressure:** 30.16 inHg
- **Cloud Cover:** 100%

## Jan 5, 2025, 3:00 PM
- **Temperature:** 33°F
- **Feels Like:** 23°F
- **Conditions:** Overcast
- **Wind:** 9 mph from 296°
- **Wind Gusts:** 23 mph
- **Humidity:** 25%
- **Pressure:** 30.15 inHg
- **Cloud Cover:** 100%

## Jan 5, 2025, 4:00 PM
- **Temperature:** 33°F
- **Feels Like:** 23°F
- **Conditions:** Overcast
- **Wind:** 8 mph from 293°
- **Wind Gusts:** 19 mph
- **Humidity:** 29%
- **Pressure:** 30.16 inHg
- **Cloud Cover:** 100%

## Jan 5, 2025, 5:00 PM
- **Temperature:** 32°F
- **Feels Like:** 23°F
- **Conditions:** Overcast
- **Wind:** 7 mph from 296°
- **Wind Gusts:** 16 mph
- **Humidity:** 32%
- **Pressure:** 30.18 inHg
- **Cloud Cover:** 99%

## Jan 5, 2025, 6:00 PM
- **Temperature:** 32°F
- **Feels Like:** 23°F
- **Conditions:** Overcast
- **Wind:** 6 mph from 310°
- **Wind Gusts:** 15 mph
- **Humidity:** 35%
- **Pressure:** 30.18 inHg
- **Cloud Cover:** 100%

## Jan 5, 2025, 7:00 PM
- **Temperature:** 31°F
- **Feels Like:** 22°F
- **Conditions:** Overcast
- **Wind:** 6 mph from 320°
- **Wind Gusts:** 12 mph
- **Humidity:** 37%
- **Pressure:** 30.18 inHg
- **Cloud Cover:** 100%

## Jan 5, 2025, 8:00 PM
- **Temperature:** 31°F
- **Feels Like:** 24°F
- **Conditions:** Overcast
- **Wind:** 3 mph from 318°
- **Wind Gusts:** 8 mph
- **Humidity:** 38%
- **Pressure:** 30.14 inHg
- **Cloud Cover:** 100%

## Jan 5, 2025, 9:00 PM
- **Temperature:** 31°F
- **Feels Like:** 24°F
- **Conditions:** Overcast
- **Wind:** 3 mph from 336°
- **Wind Gusts:** 6 mph
- **Humidity:** 38%
- **Pressure:** 30.14 inHg
- **Cloud Cover:** 100%

## Jan 5, 2025, 10:00 PM
- **Temperature:** 31°F
- **Feels Like:** 24°F
- **Conditions:** Overcast
- **Wind:** 2 mph from 360°
- **Wind Gusts:** 6 mph
- **Humidity:** 39%
- **Pressure:** 30.14 inHg
- **Cloud Cover:** 100%

## Jan 5, 2025, 11:00 PM
- **Temperature:** 30°F
- **Feels Like:** 23°F
- **Conditions:** Slight snow
- **Precipitation:** 0.01 in
- **Snowfall:** 0.1 in
- **Wind:** 3 mph from 343°
- **Wind Gusts:** 6 mph
- **Humidity:** 44%
- **Pressure:** 30.15 inHg
- **Cloud Cover:** 100%


## Storm Reports (NOAA SPC, preliminary)

*SPC local storm reports within 25 miles, United States only. Each SPC report day runs 12:00 UTC on its date to 12:00 UTC the next day. Preliminary reports, not exhaustive; absence does not mean no severe weather occurred.*

### 2025-01-05
No storm reports within 25 miles.

### 2025-01-06
No storm reports within 25 miles.

### 2025-01-07
No storm reports within 25 miles.

### 2025-01-08
No storm reports within 25 miles.

### 2025-01-09
No storm reports within 25 miles.

### 2025-01-10
No storm reports within 25 miles.

### 2025-01-11
No storm reports within 25 miles.

## Observed at WASHINGTON REAGAN NATIONAL AIRPORT (official daily record)
*3.3 mi from the point, elevation 13ft; official daily climate record via RCC ACIS.*

| Date | High | Low | Precip | Snow | Depth |
|---|---|---|---|---|---|
| 2025-01-05 | 37°F | 24°F | 0.00 in | 0.0 in | 0.0 in |
| 2025-01-06 | 34°F | 28°F | 0.81 in | 7.2 in | 5.0 in |
| 2025-01-07 | 35°F | 22°F | 0.00 in | 0.0 in | 6.0 in |
| 2025-01-08 | 34°F | 25°F | 0.00 in | 0.0 in | 5.0 in |
| 2025-01-09 | 34°F | 23°F | 0.00 in | 0.0 in | 4.0 in |
| 2025-01-10 | 36°F | 25°F | trace | trace | 3.0 in |
| 2025-01-11 | 39°F | 29°F | 0.07 in | 0.7 in | 4.0 in |

**Totals:** precipitation 0.88 in (plus trace) · snowfall 7.9 in (plus trace) · warmest high 39°F (Jan 11) · coldest low 22°F (Jan 7)
````

</details>
<!-- /capture:dc-observed -->

## New York — the long trend

> **You:** Has New York got warmer or wetter since 1950?

**Claude Code answered** (using `get_climate_trend`):

<!-- answer-4 -->
**Warmer, yes. Wetter, not clearly.** For the grid cell over New York, the annual mean temperature has risen **+0.40°F per decade** from 1950 to 2025, with a 90% range of +0.28 to +0.51°F. That adds up to about **3°F along the fitted line** over the 76 years, on a period mean of 53.8°F.

Annual precipitation shows a slight rise of +0.39 in per decade, but the 90% range (-0.23 to +1.02 in) runs on both sides of zero, so the tool calls it **no clear trend**. Total rainfall and melted snow average 43.4 in a year.

Two cautions from the tool itself. This is a reanalysis model grid cell of about 25-30 km, not a station record, so a local station can differ. And a trend describes the past: it is not a forecast.
<!-- /answer-4 -->

<!-- capture:nyc-trend -->
<details>
<summary>🔍 Tool call & raw server output — <code>get_climate_trend</code></summary>

**Call:**

```js
get_climate_trend({
  city_name: "New York, NY"
})
```

**The server returned** (verbatim — this is exactly what the MCP client receives):

````markdown
**Location:** New York, United States (40.7127, -74.0060)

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
````

</details>
<!-- /capture:nyc-trend -->

---

**Features shown:** `get_historical_weather` — any date from 1940-01-01, up to 366 days per call, anywhere (Open-Meteo archive) · `include_normals` — 30-year normal high/low with departure from normal, plus the US record high/low for the date and the year it was set (NOAA Regional Climate Centers) · the official daily station record for US points — high, low, precipitation, snowfall and snow depth from the nearest qualifying station (RCC ACIS), appended to `get_historical_weather` · `get_climate_trend` — the change per decade in annual mean temperature and annual precipitation since 1950, with a 90 % range and a verdict (ERA5 via Open-Meteo).

<!-- capture-stamp -->
*Captured 2026-12-25 — raw output is live data and will differ when regenerated (`npm run examples`).*
<!-- /capture-stamp -->
