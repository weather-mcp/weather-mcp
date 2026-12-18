# Wildfire season check-in — Denver & Athens

Fire season is a global question, but the *data* is not. In the US, an
interagency system tracks named incidents with acreage and containment.
Almost nowhere else does. This example asks the same two questions on both
sides of that line — and the server is explicit about which kind of answer
you're getting.

> **You:** Are there any wildfires burning near Denver? Should I be worried about smoke for my run?

**Claude Code answered** (using `get_wildfire_info`):

<!-- answer -->
There are **2 fires within 300 km of Denver, and the server rates the situation at its lowest tier, "Awareness".** That is a reading of distance and containment. It is not a promise about smoke.

Each distance is measured to the nearest edge of the fire's mapped perimeter, not to the spot where it started, and the report says so under every distance:

- **Willow** is the nearest, 82 miles away near Leadville: 7,259 acres, 100% contained. The server leaves a fully contained fire out of its danger assessment and says so.
- **Aspen Acres** is the big one, 106 miles away near Beulah: 102,003 acres, 96% contained after 165 days.

For Denver itself the practical question is smoke, not flame, so the air quality check comes next.
<!-- /answer -->

<!-- capture:wildfires -->
<details>
<summary>🔍 Tool call & raw server output — <code>get_wildfire_info</code></summary>

**Call:**

```js
get_wildfire_info({
  latitude: 39.7392,
  longitude: -104.9903,
  radius: 300
})
```

**The server returned** (verbatim — this is exactly what the MCP client receives):

````markdown
# Wildfire Information Report

**Location:** 39.7392, -104.9903
**Search Radius:** 300 km (186.4 miles)

🔥 **Found 2 active fires**
   - 2 wildfires

## Willow

**Type:** 🔥 Wildfire
**Distance:** 132.3 km (82.21 mi)
**Measured to:** nearest edge of the mapped fire perimeter
**Location:** US-CO, Lake County near Leadville
**Point of Origin (reported):** 39.1872, -106.4753

### Status
**Size:** 7259 acres (2937 hectares)
**Containment:** 100% ██████████
**Discovery Date:** 6/28/2026
**Days Active:** 172

---

## Aspen Acres

**Type:** 🔥 Wildfire
**Distance:** 169.9 km (105.57 mi)
**Measured to:** nearest edge of the mapped fire perimeter
**Location:** US-CO, Custer County near Beulah
**Point of Origin (reported):** 38.1500, -105.1855

### Status
**Size:** 102003 acres (41279 hectares)
**Containment:** 96% █████████░
**Discovery Date:** 6/29/2026
**Days Active:** 171

---


## Safety Assessment

ℹ️ Nearest fire (Willow, 132.3 km) is 100% contained and excluded from the danger assessment.

ℹ️ **AWARENESS** - Wildfire detected within 300 km
- Stay informed about fire progression
- Air quality may be affected by smoke


---
*Data source: NIFC (National Interagency Fire Center) WFIGS*
*Wildfire data is updated throughout the day. Always consult official sources for evacuation orders and emergency information.*
*For active incidents and evacuation orders, visit: https://inciweb.nwcg.gov/*
````

</details>
<!-- /capture:wildfires -->

**And for smoke / air quality** (using `get_air_quality`):

<!-- answer-2 -->
**US AQI is 57, "Moderate".** The smoke signal, PM2.5, reads 21 μg/m³. The report says air quality is acceptable, and that unusually sensitive people may want to cut back on prolonged outdoor exertion. The European AQI scale rates the same hour 64 ("Poor"), so the two scales differ here.

This report does not trace the particles to any fire. It is a single reading for 11:00 PM, and the UV index at that hour is 0.0 (Low). Check again before you head out.
<!-- /answer-2 -->

<!-- capture:air-quality -->
<details>
<summary>🔍 Tool call & raw server output — <code>get_air_quality</code></summary>

**Call:**

```js
get_air_quality({
  latitude: 39.7392,
  longitude: -104.9903
})
```

**The server returned** (verbatim — this is exactly what the MCP client receives):

````markdown
# Air Quality Report

**Location:** 39.7392, -104.9903
**Timezone:** America/Denver
**Elevation:** 1599m

**Observation Time:** 12/17/2026, 9:00:00 PM

## 🟡 US Air Quality Index: 67

**Category:** Moderate (Yellow)
**Main pollutant:** PM2.5
**Description:** Air quality is acceptable

**Health Implications:**
Air quality is acceptable; however, unusually sensitive people may experience minor respiratory symptoms.

⚠️ **Caution:** Unusually sensitive people should consider reducing prolonged outdoor exertion.

## 🟢 UV Index: 0.0

**Level:** Low
**Description:** Minimal protection required
**Recommendation:** No protection required. You can safely stay outside.

## Pollutant Concentrations

**PM2.5 (Fine Particulate Matter):** 27 μg/m³
**PM10 (Coarse Particulate Matter):** 28 μg/m³
**Ozone (O₃):** 17 μg/m³
**Nitrogen Dioxide (NO₂):** 60 μg/m³
**Sulfur Dioxide (SO₂):** 2.4 μg/m³
**Carbon Monoxide (CO):** 205 μg/m³
**Aerosol Optical Depth:** 0.070 (atmospheric haze indicator)

*European AQI: 60 (Moderate)*
````

</details>
<!-- /capture:air-quality -->

**And the fire-weather side of it** (using `get_current_conditions` with `include_fire_weather`):

<!-- answer-3 -->
**NOAA's seasonal fire risk is Low for now (winter), so Haines, Grassland Fire Danger, and Red Flag Threat are not being calculated.** The station reports 34°F, with a wind chill of 27°F.

The report does give a smoke-dispersion picture: a **688 ft mixing height (very poor dispersion)** with a 10 mph transport wind. If something did ignite, the smoke would tend to sit low rather than lift away.

A Low seasonal rating does not mean wet ground. On the US Drought Monitor map of 2026-12-08, **51% of Denver County is in D2 Severe Drought** and 100% is at least abnormally dry (D0). The drought area is unchanged from four weeks earlier. These are shares of the county's area, not a reading at your point.

Note where these numbers come from: NOAA **publishes** fire-weather indices for US points, so on this path the server reports them rather than deriving anything.
<!-- /answer-3 -->

<!-- capture:denver-fire-weather -->
<details>
<summary>🔍 Tool call & raw server output — <code>get_current_conditions</code></summary>

**Call:**

```js
get_current_conditions({
  latitude: 39.7392,
  longitude: -104.9903,
  include_fire_weather: true
})
```

**The server returned** (verbatim — this is exactly what the MCP client receives):

````markdown
# Current Weather Conditions

**Station:** https://api.weather.gov/stations/KBJC
**Time:** Dec 17, 2026, 7:45 PM MST (2 hours ago)

⚠️ **This observation is 2 hours old** — the station may have stopped reporting. Conditions may have changed substantially.

**Conditions:** Clear
**Temperature:** 36°F
**Feels Like (Wind Chill):** 30°F
**Wind:** 7 mph from 310°
**Pressure:** 30.16 inHg
**Visibility:** 10.0 miles (clear)
**Cloud Cover:** Clear

## Fire Weather

ℹ️ **Seasonal Fire Risk:** Low
Winter season with minimal fire risk due to cold temperatures, snow cover, or high humidity. Fire danger indices are calculated during dry, warm periods with elevated fire potential.

**Atmospheric Monitoring:**
**Mixing Height:** 627 ft (very poor dispersion)
**Transport Wind:** 12 mph (moderate smoke transport)

*Fire danger indices (Haines Index, Grassland Fire Danger, Red Flag Threat) are calculated during elevated fire risk periods, typically during dry seasons or when Red Flag conditions are possible.*

🏜️ **Drought (US Drought Monitor, map of 2026-12-15):** Denver County, CO — 51% of the county in D2 Severe Drought, 100% at least abnormally dry (D0). Drought area (D1–D4) unchanged from four weeks earlier.

---
*Data source: NOAA National Weather Service*
````

</details>
<!-- /capture:denver-fire-weather -->

---

## The same two questions, outside the US

> **You:** I'm in Athens next week and it's peak fire season. Same check — anything burning, and how dangerous are the conditions?

**Claude Code answered** (using `get_wildfire_info`):

<!-- answer-4 -->
**9 satellite heat detections in the last 3 days within 200 km of Athens, in 5 clusters, and the server's safety tier is High Alert.** The nearest cluster is 19.9 km west-northwest: one night-time hotspot seen by NOAA-20 about 30.4 hours ago, peak intensity 1.1 MW. A second cluster sits 24.1 km northwest. Both are inside the 25 km distance that sets the tier.

Read this differently from the Denver answer, because it *is* different data:

- Outside the US there are **hotspots, not incidents.** There are no fire names, no acreage, no containment percentages. What a satellite sees is heat.
- Some detections may not be wildfires at all. The server says so up front: detections can be industrial heat sources, gas flares, or agricultural burns.
- Two satellites contribute, so one fire seen on two overpasses counts every detection. Each cluster names the satellites that saw it.
- An empty result would not have been an all-clear either. Cloud cover hides fires from satellites, and small or new fires can slip between overpasses.

The report adds a separate **fire danger forecast from EFFIS**, the European Forest Fire Information System: Low for Saturday (FWI 2.2), Sunday (4.5) and Monday (2.9). That rates how readily a fire would start and spread in the forecast weather. It is not a sign that nothing is burning, and it does not cancel the detections above. Check the nearby clusters against local news and the Greek fire service.
<!-- /answer-4 -->

<!-- capture:athens-hotspots -->
<details>
<summary>🔍 Tool call & raw server output — <code>get_wildfire_info</code></summary>

**Call:**

```js
get_wildfire_info({
  latitude: 37.9838,
  longitude: 23.7275,
  radius: 200,
  day_range: 3
})
```

**The server returned** (verbatim — this is exactly what the MCP client receives):

````markdown
# Wildfire Information Report

**Location:** 37.9838, 23.7275
**Search Radius:** 200 km (124.3 miles)
**Source:** NASA FIRMS satellite fire detections (VIIRS, near real-time)
**Satellites:** NOAA-20, NOAA-21 (VIIRS)

⚠️ Satellite heat detections — not managed incident data. No fire names, sizes, or containment are available; detections may include industrial heat sources, gas flares, or agricultural burns.

*Multi-day detection history requires a free FIRMS_MAP_KEY; showing the last 24 hours.*

🔥 **9 satellite fire detections in the last 24 h, grouped into 5 clusters within 200 km**

## Detection Cluster 1

**Detections:** 2 hotspots (2 day / 0 night)
**Distance:** 19.0 km (11.81 mi) WNW
**Center:** 38.0667, 23.5376
**Peak intensity:** 3.5 MW (fire radiative power)
**Newest detection:** 17.2 hours ago
**Confidence:** 2 nominal
**Satellite:** NOAA-20 (VIIRS), NOAA-21 (VIIRS)

---

## Detection Cluster 2

**Detections:** 1 hotspot (1 day / 0 night)
**Distance:** 131.5 km (81.71 mi) NW
**Center:** 38.8333, 22.6780
**Peak intensity:** 4.5 MW (fire radiative power)
**Newest detection:** 16.5 hours ago
**Confidence:** 1 nominal
**Satellite:** NOAA-21 (VIIRS)

---

## Detection Cluster 3

**Detections:** 1 hotspot (0 day / 1 night)
**Distance:** 159.3 km (98.98 mi) WSW
**Center:** 37.4165, 22.0654
**Peak intensity:** 1.0 MW (fire radiative power)
**Newest detection:** 4.8 hours ago
**Confidence:** 1 nominal
**Satellite:** NOAA-20 (VIIRS)

---

## Detection Cluster 4

**Detections:** 2 hotspots (2 day / 0 night)
**Distance:** 165.0 km (102.53 mi) NNW
**Center:** 39.2370, 22.7099
**Peak intensity:** 2.3 MW (fire radiative power)
**Newest detection:** 17.2 hours ago
**Confidence:** 2 nominal
**Satellite:** NOAA-20 (VIIRS)

---

## Detection Cluster 5

**Detections:** 3 hotspots (3 day / 0 night)
**Distance:** 165.9 km (103.09 mi) WNW
**Center:** 38.3898, 21.9004
**Peak intensity:** 6.1 MW (fire radiative power)
**Newest detection:** 16.5 hours ago
**Confidence:** 3 nominal
**Satellite:** NOAA-20 (VIIRS), NOAA-21 (VIIRS)

---


## Safety Assessment

🟠 **HIGH ALERT** - Satellite fire detections within 25 km
- Monitor fire conditions closely
- Prepare for possible evacuation
- Watch for smoke and changing conditions


---
*Data source: NASA FIRMS (Fire Information for Resource Management System)*
*We acknowledge the use of data from NASA FIRMS (https://firms.modaps.eosdis.nasa.gov/), part of NASA's Earth Science Data and Information System (ESDIS).*
*Satellite detections update with each polar overpass. Always consult official sources for evacuation orders and emergency information.*

## Fire Danger Forecast (EFFIS)

*Fire Weather Index from the ECMWF forecast for the grid cell (about 8 km), with EFFIS's danger classes. It rates how readily a fire would start and spread in the forecast weather. It does not say whether a fire is burning, and EFFIS's answer carries no issue time.*

- **Fri Dec 18:** Low (FWI 4.2)
- **Sat Dec 19:** Low (FWI 4.4)
- **Sun Dec 20:** Low (FWI 2.8)

*Source: European Forest Fire Information System (EFFIS), Copernicus Emergency Management Service, © European Union, CC BY 4.0. FWI rounded to one decimal.*
````

</details>
<!-- /capture:athens-hotspots -->

**And the conditions themselves** (using `get_current_conditions` with `include_fire_weather`):

<!-- answer-5 -->
**Conditions right now: Fosberg index 1 (Low)**, on an overcast morning (55°F, 89% humidity, 2 mph wind gusting to 6). The index is a *now* number, not a forecast.

The dryness lines are **vapour-pressure deficit 0.2 kPa (low drying power)** and **topsoil moisture 0.37 m³/m³ (wet)**, with today's range topping out at 63°F. That says little about later days, so check again closer to the trip.

Two notes the server makes itself, worth repeating:

- **This index is computed here, not issued by an authority.** The server derives Fosberg from temperature, humidity, and wind and labels it *"not an official fire-danger rating."* It is a different measure from the EFFIS Fire Weather Index shown in the wildfire report above. For an actual warning, heed the Hellenic Fire Service.
- The underlying values are **model-interpolated, not a station observation**, and the footer says so. If you want a real instrument reading, `source: "metar"` pulls the nearest airport.
<!-- /answer-5 -->

<!-- capture:athens-fire-weather -->
<details>
<summary>🔍 Tool call & raw server output — <code>get_current_conditions</code></summary>

**Call:**

```js
get_current_conditions({
  latitude: 37.9838,
  longitude: 23.7275,
  include_fire_weather: true
})
```

**The server returned** (verbatim — this is exactly what the MCP client receives):

````markdown
# Current Weather Conditions

**Time:** Dec 18, 2026, 6:45 AM GMT+2

**Conditions:** Clear sky
**Temperature:** 39°F
**Feels Like:** 34°F
**Today's Range:** High 57°F / Low 38°F
**Dewpoint:** 32°F
**Humidity:** 75%
**Wind:** 3 mph from 45°, gusting to 7 mph
**Pressure:** 30.27 inHg
**Cloud Cover:** 0%

## Fire Weather

**🟢 Fosberg Fire Weather Index:** 3 (Low)
Computed from current temperature, humidity, and sustained wind. Higher values mean faster potential fire spread in fine fuels.

**Dryness context:**
- **Vapour-pressure deficit:** 0.2 kPa (low drying power)
- **Topsoil moisture (top 1 cm):** 0.37 m³/m³ (wet)

*Derived by this server from Open-Meteo model data — not an official fire-danger rating. Heed warnings from your national fire authority.*

---
*Data source: Open-Meteo (Global) — model-interpolated values, not station observations*
````

</details>
<!-- /capture:athens-fire-weather -->

---

**Features shown:** `get_wildfire_info` on both paths — NIFC named incidents in the US (containment, distance to the mapped perimeter, safety tier) and NASA FIRMS satellite heat detections everywhere else (clustered hotspots from NOAA-20 and NOAA-21, each cluster naming the satellites that saw it, no names or containment, never an all-clear), then the EFFIS fire danger forecast for the next days (an FWI and danger class, a forecast of conditions and not a sign that nothing is burning) · `get_current_conditions` with `include_fire_weather` on both paths — NOAA's published indices in the US, followed by the county's weekly US Drought Monitor line, and a server-computed Fosberg index with dryness context elsewhere, each labeled for what it is · `get_air_quality` on the US path — US AQI scale, pollutant breakdown (PM2.5 is the smoke signal), UV index, health recommendations.

<!-- capture-stamp -->
*Captured 2026-12-18 — raw output is live data and will differ when regenerated (`npm run examples`).*
<!-- /capture-stamp -->
