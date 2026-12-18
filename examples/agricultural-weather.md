# Agricultural weather — corn in Iowa, metric Nairobi

> **You:** Is it a good week to plant corn near Ames, Iowa? And what does the growing picture look like in Nairobi?

**Claude Code answered** (using `get_agricultural_weather` with `city_name: "Ames, Iowa"` and `crop: "corn"`, then with Nairobi's coordinates and `units: "metric"`):

<!-- answer -->
Not in Ames: it is December, and the week adds **0 °F-days** of corn growing degree days (base 50 °F, cap 86 °F, all 7 days counted). The soil is cold: the daily mean at 6 cm (2 in) runs **34-38°F**, and the surface touches **32°F** on Sunday, December 13. Soil moisture is steady near **30%** by volume. Reference evapotranspiration (ET0) totals **0.23 in** for the week and precipitation **0.13 in**, on Thursday and Saturday.

Nairobi is the opposite. At the default 10 °C base the week adds **81 °C-days**, about **11-12 °C-days** a day. ET0 totals **31.5 mm** against **3.4 mm** of precipitation, and the top 1 cm of soil dries from **21%** to **18%** by volume. Soil at 6 cm holds **22-24°C** all week.

All of this is **modelled** (DWD ICON, via Open-Meteo, for the grid cell at the point), not measured in a field. ET0 is for a well-watered grass surface; the tool does not apply a crop coefficient. Crop bases and caps are project heuristics, not an official rating.
<!-- /answer -->

<!-- capture:ames -->
<details>
<summary>🔍 Tool call & raw server output — <code>get_agricultural_weather</code></summary>

**Call:**

```js
get_agricultural_weather({
  city_name: "Ames, Iowa",
  crop: "corn"
})
```

**The server returned** (verbatim — this is exactly what the MCP client receives):

````markdown
**Location:** Ames, Story County, Iowa, United States (42.0268, -93.6170)

# Agricultural Weather

*Modelled by DWD ICON via Open-Meteo for the grid cell at this point, not measured in the field; next 7 days.*

## Daily

| Date | GDD (°F-days) | ET0 (in) | Precipitation (in) |
|---|---|---|---|
| Thu Dec 17 | 0.0 | 0.03 | 0.01 |
| Fri Dec 18 | 0.0 | 0.03 | 0.00 |
| Sat Dec 19 | 0.0 | 0.03 | 0.00 |
| Sun Dec 20 | 0.0 | 0.03 | 0.00 |
| Mon Dec 21 | 0.0 | 0.04 | 0.00 |
| Tue Dec 22 | 2.5 | 0.03 | 0.04 |
| Wed Dec 23 | 0.0 | 0.04 | 0.00 |
| **7-day total** | 3 | 0.23 | 0.04 |

## Growing Degree Days

- **Base:** 50 °F, upper cap 86 °F (corn; modified method: daily high and low held between base and cap). Crop bases and caps are project heuristics from common published conventions, not an official rating.
- **Next 7 days:** 3 °F-days (7 of 7 days).

## Soil Temperature (daily mean)

| Date | 0 cm (surface) | 6 cm (2 in) | 18 cm (7 in) | 54 cm (21 in) |
|---|---|---|---|---|
| Thu Dec 17 | 31°F | 30°F | 32°F | 42°F |
| Fri Dec 18 | 29°F | 31°F | 33°F | 41°F |
| Sat Dec 19 | 31°F | 31°F | 34°F | 41°F |
| Sun Dec 20 | 34°F | 32°F | 34°F | 41°F |
| Mon Dec 21 | 36°F | 35°F | 35°F | 40°F |
| Tue Dec 22 | 44°F | 43°F | 39°F | 40°F |
| Wed Dec 23 | 26°F | 33°F | 38°F | 41°F |

## Soil Moisture (daily mean, % water by volume)

| Date | 0–1 cm | 1–3 cm | 3–9 cm | 9–27 cm | 27–81 cm |
|---|---|---|---|---|---|
| Thu Dec 17 | 24% | 24% | 25% | 28% | 30% |
| Fri Dec 18 | 24% | 24% | 25% | 28% | 30% |
| Sat Dec 19 | 24% | 24% | 25% | 28% | 30% |
| Sun Dec 20 | 25% | 25% | 26% | 28% | 30% |
| Mon Dec 21 | 25% | 26% | 26% | 27% | 29% |
| Tue Dec 22 | 26% | 26% | 26% | 27% | 29% |
| Wed Dec 23 | 26% | 27% | 27% | 27% | 29% |

*ET0 is the FAO-56 reference evapotranspiration of a well-watered grass surface. A crop's water use is ET0 × that crop's coefficient, which is not computed here.*

*Source: Open-Meteo (DWD ICON model)*
````

</details>
<!-- /capture:ames -->

<!-- capture:nairobi -->
<details>
<summary>🔍 Tool call & raw server output — <code>get_agricultural_weather</code></summary>

**Call:**

```js
get_agricultural_weather({
  latitude: -1.29,
  longitude: 36.82,
  units: "metric"
})
```

**The server returned** (verbatim — this is exactly what the MCP client receives):

````markdown
# Agricultural Weather

*Modelled by DWD ICON via Open-Meteo for the grid cell at this point, not measured in the field; next 7 days.*

## Daily

| Date | GDD (°C-days) | ET0 (mm) | Precipitation (mm) |
|---|---|---|---|
| Fri Dec 18 | 10.6 | 3.5 | 5.2 |
| Sat Dec 19 | 11.3 | 4.1 | 0.2 |
| Sun Dec 20 | 11.5 | 4.5 | 0.0 |
| Mon Dec 21 | 11.4 | 5.0 | 0.0 |
| Tue Dec 22 | 11.8 | 4.7 | 0.0 |
| Wed Dec 23 | 11.4 | 4.6 | 0.0 |
| Thu Dec 24 | 10.4 | 3.5 | 0.6 |
| **7-day total** | 78 | 29.9 | 6.0 |

## Growing Degree Days

- **Base:** 10 °C (default base; simple average). Crop bases and caps are project heuristics from common published conventions, not an official rating.
- **Next 7 days:** 78 °C-days (7 of 7 days).

## Soil Temperature (daily mean)

| Date | 0 cm (surface) | 6 cm | 18 cm | 54 cm |
|---|---|---|---|---|
| Fri Dec 18 | 22°C | 22°C | 22°C | 22°C |
| Sat Dec 19 | 22°C | 22°C | 22°C | 22°C |
| Sun Dec 20 | 23°C | 22°C | 22°C | 22°C |
| Mon Dec 21 | 23°C | 23°C | 22°C | 22°C |
| Tue Dec 22 | 23°C | 23°C | 23°C | 22°C |
| Wed Dec 23 | 22°C | 22°C | 22°C | 22°C |
| Thu Dec 24 | 22°C | 22°C | 22°C | 22°C |

## Soil Moisture (daily mean, % water by volume)

| Date | 0–1 cm | 1–3 cm | 3–9 cm | 9–27 cm | 27–81 cm |
|---|---|---|---|---|---|
| Fri Dec 18 | 31% | 31% | 30% | 27% | 26% |
| Sat Dec 19 | 27% | 27% | 28% | 27% | 26% |
| Sun Dec 20 | 25% | 26% | 26% | 27% | 26% |
| Mon Dec 21 | 24% | 24% | 25% | 26% | 26% |
| Tue Dec 22 | 23% | 23% | 24% | 25% | 26% |
| Wed Dec 23 | 21% | 22% | 23% | 24% | 26% |
| Thu Dec 24 | 22% | 22% | 22% | 24% | 26% |

*ET0 is the FAO-56 reference evapotranspiration of a well-watered grass surface. A crop's water use is ET0 × that crop's coefficient, which is not computed here.*

*Source: Open-Meteo (DWD ICON model)*
````

</details>
<!-- /capture:nairobi -->

---

**Features shown:** one call for any point on Earth · growing degree days against a crop's base and cap (corn: 50 °F and 86 °F, modified method) or the 10 °C default, with a 7-day total and the count of days used · daily reference evapotranspiration (ET0) and precipitation · daily mean soil temperature at four depths and soil moisture at five · metric or imperial output from one `units` parameter · a plain statement that the values are modelled, not measured, and what ET0 means

<!-- capture-stamp -->
*Captured 2026-12-18 — raw output is live data and will differ when regenerated (`npm run examples`).*
<!-- /capture-stamp -->
