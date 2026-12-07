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
| Mon Dec 7 | 0.0 | 0.04 | 0.00 |
| Tue Dec 8 | 0.0 | 0.03 | 0.00 |
| Wed Dec 9 | 0.0 | 0.03 | 0.00 |
| Thu Dec 10 | 0.0 | 0.02 | 0.08 |
| Fri Dec 11 | 0.0 | 0.03 | 0.00 |
| Sat Dec 12 | 0.0 | 0.03 | 0.05 |
| Sun Dec 13 | 0.0 | 0.04 | 0.00 |
| **7-day total** | 0 | 0.23 | 0.13 |

## Growing Degree Days

- **Base:** 50 °F, upper cap 86 °F (corn; modified method: daily high and low held between base and cap). Crop bases and caps are project heuristics from common published conventions, not an official rating.
- **Next 7 days:** 0 °F-days (7 of 7 days).

## Soil Temperature (daily mean)

| Date | 0 cm (surface) | 6 cm (2 in) | 18 cm (7 in) | 54 cm (21 in) |
|---|---|---|---|---|
| Mon Dec 7 | 35°F | 37°F | 41°F | 47°F |
| Tue Dec 8 | 35°F | 36°F | 39°F | 47°F |
| Wed Dec 9 | 35°F | 36°F | 39°F | 46°F |
| Thu Dec 10 | 35°F | 36°F | 39°F | 45°F |
| Fri Dec 11 | 34°F | 35°F | 38°F | 44°F |
| Sat Dec 12 | 37°F | 38°F | 40°F | 44°F |
| Sun Dec 13 | 32°F | 34°F | 38°F | 44°F |

## Soil Moisture (daily mean, % water by volume)

| Date | 0–1 cm | 1–3 cm | 3–9 cm | 9–27 cm | 27–81 cm |
|---|---|---|---|---|---|
| Mon Dec 7 | 31% | 31% | 31% | 32% | 31% |
| Tue Dec 8 | 30% | 30% | 30% | 31% | 31% |
| Wed Dec 9 | 30% | 30% | 30% | 31% | 31% |
| Thu Dec 10 | 30% | 30% | 30% | 30% | 31% |
| Fri Dec 11 | 30% | 30% | 30% | 30% | 31% |
| Sat Dec 12 | 29% | 29% | 30% | 30% | 31% |
| Sun Dec 13 | 29% | 29% | 29% | 30% | 31% |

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
| Mon Dec 7 | 10.6 | 3.5 | 1.0 |
| Tue Dec 8 | 10.9 | 4.3 | 0.6 |
| Wed Dec 9 | 12.1 | 4.9 | 0.1 |
| Thu Dec 10 | 12.1 | 5.3 | 0.8 |
| Fri Dec 11 | 11.7 | 4.4 | 0.6 |
| Sat Dec 12 | 11.1 | 3.6 | 0.3 |
| Sun Dec 13 | 12.1 | 5.6 | 0.0 |
| **7-day total** | 81 | 31.5 | 3.4 |

## Growing Degree Days

- **Base:** 10 °C (default base; simple average). Crop bases and caps are project heuristics from common published conventions, not an official rating.
- **Next 7 days:** 81 °C-days (7 of 7 days).

## Soil Temperature (daily mean)

| Date | 0 cm (surface) | 6 cm | 18 cm | 54 cm |
|---|---|---|---|---|
| Mon Dec 7 | 22°C | 22°C | 23°C | 23°C |
| Tue Dec 8 | 22°C | 22°C | 22°C | 22°C |
| Wed Dec 9 | 24°C | 23°C | 23°C | 22°C |
| Thu Dec 10 | 24°C | 24°C | 23°C | 22°C |
| Fri Dec 11 | 23°C | 23°C | 23°C | 23°C |
| Sat Dec 12 | 22°C | 22°C | 23°C | 23°C |
| Sun Dec 13 | 24°C | 23°C | 23°C | 22°C |

## Soil Moisture (daily mean, % water by volume)

| Date | 0–1 cm | 1–3 cm | 3–9 cm | 9–27 cm | 27–81 cm |
|---|---|---|---|---|---|
| Mon Dec 7 | 21% | 21% | 21% | 22% | 26% |
| Tue Dec 8 | 21% | 21% | 21% | 22% | 26% |
| Wed Dec 9 | 20% | 21% | 21% | 22% | 25% |
| Thu Dec 10 | 20% | 21% | 21% | 22% | 25% |
| Fri Dec 11 | 20% | 20% | 21% | 22% | 25% |
| Sat Dec 12 | 20% | 20% | 21% | 22% | 25% |
| Sun Dec 13 | 18% | 19% | 20% | 22% | 25% |

*ET0 is the FAO-56 reference evapotranspiration of a well-watered grass surface. A crop's water use is ET0 × that crop's coefficient, which is not computed here.*

*Source: Open-Meteo (DWD ICON model)*
````

</details>
<!-- /capture:nairobi -->

---

**Features shown:** one call for any point on Earth · growing degree days against a crop's base and cap (corn: 50 °F and 86 °F, modified method) or the 10 °C default, with a 7-day total and the count of days used · daily reference evapotranspiration (ET0) and precipitation · daily mean soil temperature at four depths and soil moisture at five · metric or imperial output from one `units` parameter · a plain statement that the values are modelled, not measured, and what ET0 means

<!-- capture-stamp -->
*Captured 2026-12-07 — raw output is live data and will differ when regenerated (`npm run examples`).*
<!-- /capture-stamp -->
