# Space weather — Fairbanks and Hobart

> **You:** Any chance of seeing the aurora from Fairbanks tonight? And what about from Hobart?

**Claude Code answered** (using `get_space_weather` with `city_name: "Fairbanks, AK"`, then with Hobart's coordinates):

<!-- answer -->
Not right now, from either place, though activity is up. The latest planetary Kp is **3.67**, an estimate for the 3-hour period from 00:00Z, and NOAA's geomagnetic storm scale is below G1. SWPC has a geomagnetic storm **watch** out for Saturday, December 5 (UTC) at **G1 (Minor)**, and a **warning** in effect that the K-index is expected to reach 4, valid until 12:00Z on December 5. NOAA's outlook for Sunday and Monday (UTC days) tops out at Kp 3.67 and 2.67, both below G1. The radio blackout and solar radiation storm scales are below R1 and S1.

**Fairbanks:** NOAA's OVATION model gives a **3%** chance of aurora overhead, for 01:41Z, at the nearest 1° grid cell (65°N, 148°W). It is not dark yet: the Sun is 5° below the horizon, and dark means more than 12° below. With the watch and the warning in effect, ask again after dark. The model's chance leaves out cloud cover, so check the cloud forecast too.

**Hobart:** **0%** at its grid cell (43°S, 147°E), and it is daytime there: the Sun is 66° above the horizon. Ask again after dark if the watch holds.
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

**Planetary Kp:** 2.67 (estimated, 3-hour period from 2026-12-18 03:00Z)
**NOAA geomagnetic storm scale:** below G1 (none) (as of 2026-12-18 03:53Z)
**NOAA radio blackout scale:** below R1 (none) (as of 2026-12-18 03:53Z)
**NOAA solar radiation storm scale:** below S1 (none) (as of 2026-12-18 03:53Z)

## SWPC Watches and Warnings

**Geomagnetic storm watch** (issued 2026-12-17 08:36Z): Fri Dec 18: below G1 (none), Sat Dec 19: below G1 (none), Sun Dec 20: G1 (Minor) — a newer watch message could not be read (below) and may supersede it.
**Warnings:** none in effect.

**Could not be read** — whether these are in effect is unknown; not an all-clear:
- SWPC message WATA20, serial 1143, issued 2026-12-17 08:37Z

## 3-Day Kp Outlook (UTC days)

- **Sat Dec 19:** max Kp 3.33 · NOAA forecast scale: below G1 (none) · radio blackout chance: R1-R2 1%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%
- **Sun Dec 20:** max Kp 5.00 — G1 (Minor) · NOAA forecast scale: G1 (minor) · radio blackout chance: R1-R2 1%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%

## Aurora at Fairbanks, Fairbanks North Star Borough, Alaska, United States

**2%** probability of aurora overhead per NOAA's OVATION model, valid for 2026-12-18 05:04Z (nearest 1° grid cell, 65°N, 148°W).
Dark here now: the Sun is 22° below the horizon.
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

**Planetary Kp:** 2.67 (estimated, 3-hour period from 2026-12-18 03:00Z)
**NOAA geomagnetic storm scale:** below G1 (none) (as of 2026-12-18 03:53Z)
**NOAA radio blackout scale:** below R1 (none) (as of 2026-12-18 03:53Z)
**NOAA solar radiation storm scale:** below S1 (none) (as of 2026-12-18 03:53Z)

## SWPC Watches and Warnings

**Geomagnetic storm watch** (issued 2026-12-17 08:36Z): Fri Dec 18: below G1 (none), Sat Dec 19: below G1 (none), Sun Dec 20: G1 (Minor) — a newer watch message could not be read (below) and may supersede it.
**Warnings:** none in effect.

**Could not be read** — whether these are in effect is unknown; not an all-clear:
- SWPC message WATA20, serial 1143, issued 2026-12-17 08:37Z

## 3-Day Kp Outlook (UTC days)

- **Sat Dec 19:** max Kp 3.33 · NOAA forecast scale: below G1 (none) · radio blackout chance: R1-R2 1%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%
- **Sun Dec 20:** max Kp 5.00 — G1 (Minor) · NOAA forecast scale: G1 (minor) · radio blackout chance: R1-R2 1%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%

## Aurora at -42.88, 147.33

**0%** probability of aurora overhead per NOAA's OVATION model, valid for 2026-12-18 05:04Z (nearest 1° grid cell, 43°S, 147°E).
Not dark here now: the Sun is 60° above the horizon (dark means more than 12° below).
*This chance does not include cloud cover; get_current_conditions gives the cloud cover here.*

*Source: NOAA Space Weather Prediction Center (SWPC)*
````

</details>
<!-- /capture:hobart -->

---

**Features shown:** one call for any point on Earth, northern or southern hemisphere · the current planetary Kp with its 3-hour period, and NOAA's geomagnetic storm, radio blackout and solar radiation storm scales · the SWPC geomagnetic storm watch and the warnings in effect · a maximum-Kp outlook by complete UTC day, with NOAA's forecast scale and the radio blackout and solar radiation storm chances · the OVATION probability of aurora overhead at the nearest 1° grid cell, with its valid time · whether it is dark at the point now · a plain statement that the probability leaves out cloud cover

<!-- capture-stamp -->
*Captured 2026-12-18 — raw output is live data and will differ when regenerated (`npm run examples`).*
<!-- /capture-stamp -->
