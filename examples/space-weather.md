# Space weather — Fairbanks and Hobart

> **You:** Any chance of seeing the aurora from Fairbanks tonight? And what about from Hobart?

**Claude Code answered** (using `get_space_weather` with `city_name: "Fairbanks, AK"`, then with Hobart's coordinates):

<!-- answer -->
Not right now, from either place. Geomagnetic activity is quiet. The latest planetary Kp is **2.00**, an estimate for the 3-hour period from 21:00Z, and NOAA's geomagnetic storm scale is below G1. NOAA's outlook for Tuesday and Wednesday (UTC days) tops out at Kp 1.67, so nothing is building.

**Fairbanks:** NOAA's OVATION model gives a **0%** chance of aurora overhead, for 22:07Z, at the nearest 1° grid cell (65°N, 148°W). It is also not dark yet: the Sun is 3° above the horizon. The model's chance is a snapshot, so ask again after dark. It also leaves out cloud cover, so check the cloud forecast too.

**Hobart:** also **0%** at its grid cell (43°S, 147°E), and it is daytime there: the Sun is 26° above the horizon. With Kp this low, the aurora australis is unlikely to reach Tasmania's sky.
<!-- /answer -->

<!-- capture:fairbanks -->
<details>
<summary>🔍 Tool call & raw server output — <code>get_space_weather</code></summary>

**Call:**

```js
get_space_weather({
  city_name: "Fairbanks, AK"
})
```

**The server returned** (verbatim — this is exactly what the MCP client receives):

````markdown
**Location:** Fairbanks, Fairbanks North Star Borough, Alaska, United States (64.8378, -147.7167)

# Space Weather

## Geomagnetic Activity Now

**Planetary Kp:** 2.00 (estimated, 3-hour period from 2026-11-30 21:00Z)
**NOAA geomagnetic storm scale:** below G1 (none) (as of 2026-11-30 21:00Z)

## 3-Day Kp Outlook (UTC days)

- **Tue Dec 1:** max Kp 1.67 · NOAA forecast scale: below G1 (none)
- **Wed Dec 2:** max Kp 1.67 · NOAA forecast scale: below G1 (none)

## Aurora at Fairbanks, Fairbanks North Star Borough, Alaska, United States

**0%** probability of aurora overhead per NOAA's OVATION model, valid for 2026-11-30 22:07Z (nearest 1° grid cell, 65°N, 148°W).
Not dark here now: the Sun is 3° above the horizon (dark means more than 12° below).
*This chance does not include cloud cover; get_current_conditions gives the cloud cover here.*

*Source: NOAA Space Weather Prediction Center (SWPC)*
````

</details>
<!-- /capture:fairbanks -->

<!-- capture:hobart -->
<details>
<summary>🔍 Tool call & raw server output — <code>get_space_weather</code></summary>

**Call:**

```js
get_space_weather({
  latitude: -42.88,
  longitude: 147.33
})
```

**The server returned** (verbatim — this is exactly what the MCP client receives):

````markdown
# Space Weather

## Geomagnetic Activity Now

**Planetary Kp:** 2.00 (estimated, 3-hour period from 2026-11-30 21:00Z)
**NOAA geomagnetic storm scale:** below G1 (none) (as of 2026-11-30 21:00Z)

## 3-Day Kp Outlook (UTC days)

- **Tue Dec 1:** max Kp 1.67 · NOAA forecast scale: below G1 (none)
- **Wed Dec 2:** max Kp 1.67 · NOAA forecast scale: below G1 (none)

## Aurora at -42.88, 147.33

**0%** probability of aurora overhead per NOAA's OVATION model, valid for 2026-11-30 22:07Z (nearest 1° grid cell, 43°S, 147°E).
Not dark here now: the Sun is 26° above the horizon (dark means more than 12° below).
*This chance does not include cloud cover; get_current_conditions gives the cloud cover here.*

*Source: NOAA Space Weather Prediction Center (SWPC)*
````

</details>
<!-- /capture:hobart -->

---

**Features shown:** one call for any point on Earth, northern or southern hemisphere · the current planetary Kp with its 3-hour period, and NOAA's geomagnetic storm scale · a 3-day maximum-Kp outlook by UTC day · the OVATION probability of aurora overhead at the nearest 1° grid cell, with its valid time · whether it is dark at the point now · a plain statement that the probability leaves out cloud cover

<!-- capture-stamp -->
*Captured 2026-11-30 — raw output is live data and will differ when regenerated (`npm run examples`).*
<!-- /capture-stamp -->
