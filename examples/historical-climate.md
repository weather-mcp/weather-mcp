# Reaching into the past — Berlin 1945, Chicago today, Washington's January snow

The historical archive goes back to 1940, worldwide. And for US locations, current conditions can be framed against 30-year climate normals and all-time records for the date, and a past week comes with the nearest station's official daily record.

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

**Period:** 1945-07-16 to 1945-08-17
**Location:** 52.5483°N, 13.4078°E (37m elevation)
**Number of days:** 33
**Degree days (base 18°C, from daily high and low):** 23 heating · 37 cooling over 33 days
**Data source:** Open-Meteo Historical Weather API (Reanalysis)

## 7/16/1945
- **High Temperature:** 30°C
- **Low Temperature:** 20°C
- **Average Temperature:** 25°C
- **Conditions:** Moderate drizzle
- **Precipitation:** 0.90 mm
- **Max Wind Speed:** 13 km/h

## 7/17/1945
- **High Temperature:** 21°C
- **Low Temperature:** 16°C
- **Average Temperature:** 19°C
- **Conditions:** Moderate rain
- **Precipitation:** 27.10 mm
- **Max Wind Speed:** 20 km/h

## 7/18/1945
- **High Temperature:** 21°C
- **Low Temperature:** 17°C
- **Average Temperature:** 19°C
- **Conditions:** Slight rain
- **Precipitation:** 8.10 mm
- **Max Wind Speed:** 14 km/h

## 7/19/1945
- **High Temperature:** 26°C
- **Low Temperature:** 17°C
- **Average Temperature:** 21°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.50 mm
- **Max Wind Speed:** 15 km/h

## 7/20/1945
- **High Temperature:** 24°C
- **Low Temperature:** 17°C
- **Average Temperature:** 21°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.20 mm
- **Max Wind Speed:** 17 km/h

## 7/21/1945
- **High Temperature:** 24°C
- **Low Temperature:** 17°C
- **Average Temperature:** 20°C
- **Conditions:** Overcast
- **Precipitation:** 0.00 mm
- **Max Wind Speed:** 25 km/h

## 7/22/1945
- **High Temperature:** 28°C
- **Low Temperature:** 17°C
- **Average Temperature:** 22°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.30 mm
- **Max Wind Speed:** 25 km/h

## 7/23/1945
- **High Temperature:** 20°C
- **Low Temperature:** 16°C
- **Average Temperature:** 18°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.70 mm
- **Max Wind Speed:** 31 km/h

## 7/24/1945
- **High Temperature:** 22°C
- **Low Temperature:** 16°C
- **Average Temperature:** 19°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.40 mm
- **Max Wind Speed:** 23 km/h

## 7/25/1945
- **High Temperature:** 20°C
- **Low Temperature:** 13°C
- **Average Temperature:** 17°C
- **Conditions:** Mainly clear
- **Precipitation:** 0.00 mm
- **Max Wind Speed:** 14 km/h

## 7/26/1945
- **High Temperature:** 24°C
- **Low Temperature:** 11°C
- **Average Temperature:** 18°C
- **Conditions:** Overcast
- **Precipitation:** 0.00 mm
- **Max Wind Speed:** 12 km/h

## 7/27/1945
- **High Temperature:** 28°C
- **Low Temperature:** 18°C
- **Average Temperature:** 22°C
- **Conditions:** Moderate rain
- **Precipitation:** 9.30 mm
- **Max Wind Speed:** 20 km/h

## 7/28/1945
- **High Temperature:** 21°C
- **Low Temperature:** 14°C
- **Average Temperature:** 19°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.10 mm
- **Max Wind Speed:** 20 km/h

## 7/29/1945
- **High Temperature:** 18°C
- **Low Temperature:** 14°C
- **Average Temperature:** 16°C
- **Conditions:** Moderate drizzle
- **Precipitation:** 1.90 mm
- **Max Wind Speed:** 34 km/h

## 7/30/1945
- **High Temperature:** 20°C
- **Low Temperature:** 14°C
- **Average Temperature:** 17°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.70 mm
- **Max Wind Speed:** 34 km/h

## 7/31/1945
- **High Temperature:** 18°C
- **Low Temperature:** 13°C
- **Average Temperature:** 16°C
- **Conditions:** Moderate drizzle
- **Precipitation:** 1.90 mm
- **Max Wind Speed:** 29 km/h

## 8/1/1945
- **High Temperature:** 20°C
- **Low Temperature:** 14°C
- **Average Temperature:** 17°C
- **Conditions:** Moderate drizzle
- **Precipitation:** 1.50 mm
- **Max Wind Speed:** 21 km/h

## 8/2/1945
- **High Temperature:** 23°C
- **Low Temperature:** 13°C
- **Average Temperature:** 18°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.10 mm
- **Max Wind Speed:** 18 km/h

## 8/3/1945
- **High Temperature:** 19°C
- **Low Temperature:** 13°C
- **Average Temperature:** 16°C
- **Conditions:** Moderate drizzle
- **Precipitation:** 2.60 mm
- **Max Wind Speed:** 20 km/h

## 8/4/1945
- **High Temperature:** 22°C
- **Low Temperature:** 13°C
- **Average Temperature:** 18°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.90 mm
- **Max Wind Speed:** 11 km/h

## 8/5/1945
- **High Temperature:** 22°C
- **Low Temperature:** 12°C
- **Average Temperature:** 18°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.70 mm
- **Max Wind Speed:** 8 km/h

## 8/6/1945
- **High Temperature:** 25°C
- **Low Temperature:** 15°C
- **Average Temperature:** 20°C
- **Conditions:** Overcast
- **Precipitation:** 0.00 mm
- **Max Wind Speed:** 10 km/h

## 8/7/1945
- **High Temperature:** 24°C
- **Low Temperature:** 17°C
- **Average Temperature:** 20°C
- **Conditions:** Slight rain
- **Precipitation:** 6.80 mm
- **Max Wind Speed:** 14 km/h

## 8/8/1945
- **High Temperature:** 26°C
- **Low Temperature:** 17°C
- **Average Temperature:** 21°C
- **Conditions:** Moderate rain
- **Precipitation:** 14.70 mm
- **Max Wind Speed:** 17 km/h

## 8/9/1945
- **High Temperature:** 25°C
- **Low Temperature:** 17°C
- **Average Temperature:** 21°C
- **Conditions:** Moderate rain
- **Precipitation:** 22.80 mm
- **Max Wind Speed:** 19 km/h

## 8/10/1945
- **High Temperature:** 18°C
- **Low Temperature:** 14°C
- **Average Temperature:** 16°C
- **Conditions:** Slight rain
- **Precipitation:** 8.50 mm
- **Max Wind Speed:** 25 km/h

## 8/11/1945
- **High Temperature:** 17°C
- **Low Temperature:** 14°C
- **Average Temperature:** 15°C
- **Conditions:** Slight rain
- **Precipitation:** 12.90 mm
- **Max Wind Speed:** 24 km/h

## 8/12/1945
- **High Temperature:** 20°C
- **Low Temperature:** 14°C
- **Average Temperature:** 16°C
- **Conditions:** Dense drizzle
- **Precipitation:** 8.50 mm
- **Max Wind Speed:** 15 km/h

## 8/13/1945
- **High Temperature:** 20°C
- **Low Temperature:** 12°C
- **Average Temperature:** 16°C
- **Conditions:** Light drizzle
- **Precipitation:** 1.10 mm
- **Max Wind Speed:** 7 km/h

## 8/14/1945
- **High Temperature:** 22°C
- **Low Temperature:** 14°C
- **Average Temperature:** 18°C
- **Conditions:** Light drizzle
- **Precipitation:** 1.00 mm
- **Max Wind Speed:** 9 km/h

## 8/15/1945
- **High Temperature:** 22°C
- **Low Temperature:** 14°C
- **Average Temperature:** 18°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.30 mm
- **Max Wind Speed:** 20 km/h

## 8/16/1945
- **High Temperature:** 21°C
- **Low Temperature:** 15°C
- **Average Temperature:** 18°C
- **Conditions:** Light drizzle
- **Precipitation:** 0.70 mm
- **Max Wind Speed:** 20 km/h

## 8/17/1945
- **High Temperature:** 19°C
- **Low Temperature:** 13°C
- **Average Temperature:** 16°C
- **Conditions:** Overcast
- **Precipitation:** 0.00 mm
- **Max Wind Speed:** 20 km/h
````

</details>
<!-- /capture:berlin-1945 -->

> **You:** Is today's weather in Chicago normal for this time of year?

**Claude Code answered** (using `get_current_conditions` with `include_normals: true`):

<!-- answer-2 -->
Tonight is running **far milder than normal**. Chicago Midway reported **56°F** at 11:25 PM CST on December 4, with 93% humidity, against a normal high of 40°F and a normal low of 29°F for the date. Those normals are NCEI's official 1991-2020 figures for the Chicago Northerly Island station, 1.9 miles away. So late evening is sitting 16 degrees above a typical early-December afternoon high.

For perspective, the books on this date go back to 1928: the **record high is 68°F (1998)** and the record low is 7°F (1978). Tonight is well short of the record.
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

**Station:** https://api.weather.gov/stations/KMDW
**Time:** Dec 4, 2026, 11:25 PM CST (51 minutes ago)

**Temperature:** 56°F
**Dewpoint:** 54°F
**Humidity:** 93%
**Wind:** 9 mph from 230°
**Pressure:** 29.88 inHg
**Visibility:** 10.0 miles (clear)

## 📊 Climate Context

**Normal High:** 40°F
**Normal Low:** 29°F

*Climate normals based on 1991-2020 data*
*Source: NCEI 1991-2020 station normals via RCC ACIS*
**Normals station:** CHICAGO NORTHERLY ISLAND — 1.9 mi away, elevation 583ft

**Records for Dec 4:** High 68°F (1998) · Low 7°F (1978) — records since 1928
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

**Period:** 2025-01-05 to 2025-01-11
**Location:** 38.9104°N, 77.0725°W (39ft elevation)
**Number of observations:** 24 (of 168 available)
**Degree days (base 65°F, from daily high and low):** 281 heating · 0 cooling over 7 days
**Data source:** Open-Meteo Historical Weather API (Reanalysis)

## 1/5/2025, 12:00:00 AM
- **Temperature:** 24°F
- **Feels Like:** 14°F
- **Conditions:** Clear sky
- **Wind:** 8 mph from 300°
- **Humidity:** 58%
- **Pressure:** 30.19 inHg
- **Cloud Cover:** 3%

## 1/5/2025, 1:00:00 AM
- **Temperature:** 23°F
- **Feels Like:** 14°F
- **Conditions:** Clear sky
- **Wind:** 7 mph from 289°
- **Humidity:** 60%
- **Pressure:** 30.19 inHg
- **Cloud Cover:** 2%

## 1/5/2025, 2:00:00 AM
- **Temperature:** 23°F
- **Feels Like:** 14°F
- **Conditions:** Clear sky
- **Wind:** 7 mph from 279°
- **Humidity:** 60%
- **Pressure:** 30.19 inHg
- **Cloud Cover:** 0%

## 1/5/2025, 3:00:00 AM
- **Temperature:** 23°F
- **Feels Like:** 14°F
- **Conditions:** Clear sky
- **Wind:** 8 mph from 280°
- **Humidity:** 59%
- **Pressure:** 30.20 inHg
- **Cloud Cover:** 0%

## 1/5/2025, 4:00:00 AM
- **Temperature:** 23°F
- **Feels Like:** 13°F
- **Conditions:** Clear sky
- **Wind:** 8 mph from 276°
- **Humidity:** 58%
- **Pressure:** 30.21 inHg
- **Cloud Cover:** 0%

## 1/5/2025, 5:00:00 AM
- **Temperature:** 22°F
- **Feels Like:** 12°F
- **Conditions:** Clear sky
- **Wind:** 9 mph from 279°
- **Humidity:** 56%
- **Pressure:** 30.22 inHg
- **Cloud Cover:** 0%

## 1/5/2025, 6:00:00 AM
- **Temperature:** 22°F
- **Feels Like:** 12°F
- **Conditions:** Clear sky
- **Wind:** 10 mph from 287°
- **Humidity:** 53%
- **Pressure:** 30.22 inHg
- **Cloud Cover:** 13%

## 1/5/2025, 7:00:00 AM
- **Temperature:** 22°F
- **Feels Like:** 11°F
- **Conditions:** Mainly clear
- **Wind:** 10 mph from 293°
- **Humidity:** 52%
- **Pressure:** 30.24 inHg
- **Cloud Cover:** 33%

## 1/5/2025, 8:00:00 AM
- **Temperature:** 23°F
- **Feels Like:** 14°F
- **Conditions:** Mainly clear
- **Wind:** 7 mph from 283°
- **Humidity:** 49%
- **Pressure:** 30.24 inHg
- **Cloud Cover:** 33%

## 1/5/2025, 9:00:00 AM
- **Temperature:** 25°F
- **Feels Like:** 16°F
- **Conditions:** Clear sky
- **Wind:** 6 mph from 280°
- **Humidity:** 45%
- **Pressure:** 30.25 inHg
- **Cloud Cover:** 10%

## 1/5/2025, 10:00:00 AM
- **Temperature:** 27°F
- **Feels Like:** 17°F
- **Conditions:** Mainly clear
- **Wind:** 9 mph from 286°
- **Humidity:** 38%
- **Pressure:** 30.25 inHg
- **Cloud Cover:** 22%

## 1/5/2025, 11:00:00 AM
- **Temperature:** 29°F
- **Feels Like:** 18°F
- **Conditions:** Overcast
- **Wind:** 10 mph from 290°
- **Humidity:** 35%
- **Pressure:** 30.25 inHg
- **Cloud Cover:** 88%

## 1/5/2025, 12:00:00 PM
- **Temperature:** 30°F
- **Feels Like:** 19°F
- **Conditions:** Overcast
- **Wind:** 11 mph from 289°
- **Humidity:** 31%
- **Pressure:** 30.22 inHg
- **Cloud Cover:** 93%

## 1/5/2025, 1:00:00 PM
- **Temperature:** 31°F
- **Feels Like:** 20°F
- **Conditions:** Overcast
- **Wind:** 10 mph from 289°
- **Humidity:** 28%
- **Pressure:** 30.19 inHg
- **Cloud Cover:** 94%

## 1/5/2025, 2:00:00 PM
- **Temperature:** 33°F
- **Feels Like:** 22°F
- **Conditions:** Overcast
- **Wind:** 10 mph from 305°
- **Humidity:** 25%
- **Pressure:** 30.16 inHg
- **Cloud Cover:** 100%

## 1/5/2025, 3:00:00 PM
- **Temperature:** 33°F
- **Feels Like:** 23°F
- **Conditions:** Overcast
- **Wind:** 9 mph from 296°
- **Humidity:** 25%
- **Pressure:** 30.15 inHg
- **Cloud Cover:** 100%

## 1/5/2025, 4:00:00 PM
- **Temperature:** 33°F
- **Feels Like:** 23°F
- **Conditions:** Overcast
- **Wind:** 8 mph from 293°
- **Humidity:** 28%
- **Pressure:** 30.16 inHg
- **Cloud Cover:** 100%

## 1/5/2025, 5:00:00 PM
- **Temperature:** 31°F
- **Feels Like:** 22°F
- **Conditions:** Overcast
- **Wind:** 7 mph from 296°
- **Humidity:** 32%
- **Pressure:** 30.18 inHg
- **Cloud Cover:** 99%

## 1/5/2025, 6:00:00 PM
- **Temperature:** 31°F
- **Feels Like:** 22°F
- **Conditions:** Overcast
- **Wind:** 6 mph from 310°
- **Humidity:** 34%
- **Pressure:** 30.18 inHg
- **Cloud Cover:** 100%

## 1/5/2025, 7:00:00 PM
- **Temperature:** 30°F
- **Feels Like:** 21°F
- **Conditions:** Overcast
- **Wind:** 6 mph from 320°
- **Humidity:** 36%
- **Pressure:** 30.18 inHg
- **Cloud Cover:** 100%

## 1/5/2025, 8:00:00 PM
- **Temperature:** 31°F
- **Feels Like:** 23°F
- **Conditions:** Overcast
- **Wind:** 3 mph from 318°
- **Humidity:** 38%
- **Pressure:** 30.14 inHg
- **Cloud Cover:** 100%

## 1/5/2025, 9:00:00 PM
- **Temperature:** 30°F
- **Feels Like:** 23°F
- **Conditions:** Overcast
- **Wind:** 3 mph from 336°
- **Humidity:** 38%
- **Pressure:** 30.14 inHg
- **Cloud Cover:** 100%

## 1/5/2025, 10:00:00 PM
- **Temperature:** 31°F
- **Feels Like:** 23°F
- **Conditions:** Overcast
- **Wind:** 2 mph from 360°
- **Humidity:** 39%
- **Pressure:** 30.14 inHg
- **Cloud Cover:** 100%

## 1/5/2025, 11:00:00 PM
- **Temperature:** 30°F
- **Feels Like:** 23°F
- **Conditions:** Slight snow
- **Precipitation:** 0.01 in
- **Snowfall:** 0.1 in
- **Wind:** 3 mph from 343°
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

---

**Features shown:** `get_historical_weather` — any date from 1940-01-01, up to 366 days per call, anywhere (Open-Meteo archive) · `include_normals` — 30-year normal high/low with departure from normal, plus the US record high/low for the date and the year it was set (NOAA Regional Climate Centers) · the official daily station record for US points — high, low, precipitation, snowfall and snow depth from the nearest qualifying station (RCC ACIS), appended to `get_historical_weather`.

<!-- capture-stamp -->
*Captured 2026-12-05 — raw output is live data and will differ when regenerated (`npm run examples`).*
<!-- /capture-stamp -->
