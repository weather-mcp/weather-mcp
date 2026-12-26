# Space weather — Fairbanks and Hobart

> **You:** Any chance of seeing the aurora from Fairbanks tonight? And what about from Hobart?

**Claude Code answered** (using `get_space_weather` with `city_name: "Fairbanks, AK"`, then with Hobart's coordinates):

<!-- answer -->
A geomagnetic storm is under way, so Fairbanks has a real chance tonight. The latest planetary Kp is **5.67**, an estimate for the 3-hour period from 06:00Z, and NOAA's geomagnetic storm scale is at **G2 (moderate)**. SWPC has a geomagnetic storm **watch** for today, December 24 (UTC), at **G1 (Minor)**. Three **warnings** are in effect: a K-index of 6 is expected until 09:00Z, of 5 until 21:00Z, and of 4 until 23:59Z. For the rest of today, from 09:00Z, NOAA's file peaks at Kp 4.67, which is G1 (Minor), and its scale for the whole day is G2. Friday and Saturday (UTC days) top out at Kp 3.67 and 3.00, both below G1. The radio blackout and solar radiation storm scales are below R1 and S1.

**Fairbanks:** NOAA's OVATION model gives an **85%** chance of aurora overhead, for 06:52Z, at the nearest 1° grid cell (65°N, 148°W). It is dark there now: the Sun is 36° below the horizon. The model's chance leaves out cloud cover, so check the cloud forecast too.

**Hobart:** **11%** at its grid cell (43°S, 147°E), but it is daytime there: the Sun is 36° above the horizon. Ask again after dark.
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

- **Planetary Kp:** 5.67 (estimated, 3-hour period from 2026-12-24 06:00Z) — G2 (Moderate)
- **NOAA geomagnetic storm scale:** G2 (moderate) (as of 2026-12-24 06:13Z)
- **NOAA radio blackout scale:** below R1 (none) (as of 2026-12-24 06:13Z)
- **NOAA solar radiation storm scale:** below S1 (none) (as of 2026-12-24 06:13Z)

## SWPC Watches and Warnings

**Geomagnetic storm watch** (issued 2026-12-22 05:38Z): Thu Dec 24: G1 (Minor), Fri Dec 25: below G1 (none)

**Warnings in effect:**
- Valid 2026-12-23 13:32Z to 2026-12-24 23:59Z (extended): WARNING: Geomagnetic K-index of 4 expected
- Valid 2026-12-23 17:13Z to 2026-12-24 21:00Z (extended): WARNING: Geomagnetic K-index of 5 expected
- Valid 2026-12-24 05:17Z to 2026-12-24 09:00Z: WARNING: Geomagnetic K-index of 6 expected

### Alerts and summaries, last 24 hours

- 2026-12-24 06:01Z: ALERT: Geomagnetic K-index of 6 (threshold reached 2026-12-24 06:00Z)
- 2026-12-24 04:59Z: ALERT: Type II Radio Emission (begin time 2026-12-24 04:58Z)
- 2026-12-24 04:47Z: ALERT: Geomagnetic K-index of 5 (threshold reached 2026-12-24 04:36Z)
- 2026-12-23 18:37Z: ALERT: Geomagnetic K-index of 5 (threshold reached 2026-12-23 18:00Z)
- 2026-12-23 17:13Z: ALERT: Geomagnetic K-index of 4 (threshold reached 2026-12-23 17:11Z)

## 3-Day Kp Outlook (UTC days)

- **Rest of today (Thu Dec 24, from 09:00Z):** max Kp 4.67 — G1 (Minor) · NOAA forecast scale for the whole day: G2 (moderate) · radio blackout chance: R1-R2 5%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%
- **Fri Dec 25:** max Kp 3.67 · NOAA forecast scale: below G1 (none) · radio blackout chance: R1-R2 5%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%
- **Sat Dec 26:** max Kp 3.00 · NOAA forecast scale: below G1 (none) · radio blackout chance: R1-R2 5%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%

## Aurora at Fairbanks, Fairbanks North Star Borough, Alaska, United States

**85%** probability of aurora overhead per NOAA's OVATION model, valid for 2026-12-24 06:52Z (nearest 1° grid cell, 65°N, 148°W).

Dark here now: the Sun is 36° below the horizon.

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

- **Planetary Kp:** 5.67 (estimated, 3-hour period from 2026-12-24 06:00Z) — G2 (Moderate)
- **NOAA geomagnetic storm scale:** G2 (moderate) (as of 2026-12-24 06:13Z)
- **NOAA radio blackout scale:** below R1 (none) (as of 2026-12-24 06:13Z)
- **NOAA solar radiation storm scale:** below S1 (none) (as of 2026-12-24 06:13Z)

## SWPC Watches and Warnings

**Geomagnetic storm watch** (issued 2026-12-22 05:38Z): Thu Dec 24: G1 (Minor), Fri Dec 25: below G1 (none)

**Warnings in effect:**
- Valid 2026-12-23 13:32Z to 2026-12-24 23:59Z (extended): WARNING: Geomagnetic K-index of 4 expected
- Valid 2026-12-23 17:13Z to 2026-12-24 21:00Z (extended): WARNING: Geomagnetic K-index of 5 expected
- Valid 2026-12-24 05:17Z to 2026-12-24 09:00Z: WARNING: Geomagnetic K-index of 6 expected

### Alerts and summaries, last 24 hours

- 2026-12-24 06:01Z: ALERT: Geomagnetic K-index of 6 (threshold reached 2026-12-24 06:00Z)
- 2026-12-24 04:59Z: ALERT: Type II Radio Emission (begin time 2026-12-24 04:58Z)
- 2026-12-24 04:47Z: ALERT: Geomagnetic K-index of 5 (threshold reached 2026-12-24 04:36Z)
- 2026-12-23 18:37Z: ALERT: Geomagnetic K-index of 5 (threshold reached 2026-12-23 18:00Z)
- 2026-12-23 17:13Z: ALERT: Geomagnetic K-index of 4 (threshold reached 2026-12-23 17:11Z)

## 3-Day Kp Outlook (UTC days)

- **Rest of today (Thu Dec 24, from 09:00Z):** max Kp 4.67 — G1 (Minor) · NOAA forecast scale for the whole day: G2 (moderate) · radio blackout chance: R1-R2 5%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%
- **Fri Dec 25:** max Kp 3.67 · NOAA forecast scale: below G1 (none) · radio blackout chance: R1-R2 5%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%
- **Sat Dec 26:** max Kp 3.00 · NOAA forecast scale: below G1 (none) · radio blackout chance: R1-R2 5%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%

## Aurora at -42.88, 147.33

**11%** probability of aurora overhead per NOAA's OVATION model, valid for 2026-12-24 06:52Z (nearest 1° grid cell, 43°S, 147°E).

Not dark here now: the Sun is 36° above the horizon (dark means more than 12° below).

*This chance does not include cloud cover; get_current_conditions gives the cloud cover here.*

*Source: NOAA Space Weather Prediction Center (SWPC)*
````

</details>
<!-- /capture:hobart -->

---

**Features shown:** one call for any point on Earth, northern or southern hemisphere · the current planetary Kp with its 3-hour period, and NOAA's geomagnetic storm, radio blackout and solar radiation storm scales · the SWPC geomagnetic storm watch and the warnings in effect · the maximum Kp for the rest of today and for each complete UTC day after it, with NOAA's forecast scale and the radio blackout and solar radiation storm chances · the OVATION probability of aurora overhead at the nearest 1° grid cell, with its valid time · whether it is dark at the point now · a plain statement that the probability leaves out cloud cover

<!-- capture-stamp -->
*Captured 2026-12-24 — raw output is live data and will differ when regenerated (`npm run examples`).*
<!-- /capture-stamp -->
