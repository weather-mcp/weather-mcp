# Aviation briefing — JFK and Denver

> **You:** I'm flying out of JFK tonight. What does the TAF say, and is anyone reporting turbulence or ice nearby? And separately: what's going on aloft over downtown Denver?

**Claude Code answered** (using `get_aviation_weather` with `station: "KJFK"`):

<!-- answer -->
The TAF issued 20:36Z for **KJFK** is benign. It opens with wind 270° at 18 kt gusting 26 kt and a broken layer at 4,000 ft, then eases through the night to 260° at 16 kt gusting 24 kt from 00:00Z, and to wind 270° at 11 kt with no ceiling from 08:00Z. Visibility is more than 6 SM throughout. The latest METAR reads 10 SM, wind 250° at 15 kt, and the first broken layer at 18,000 ft.

Aloft, one G-AIRMET covers the point: **moderate turbulence at or above FL180** (G-AIRMET TANGO). The 10 newest pilot reports mix negative, light and moderate turbulence. They include moderate turbulence at FL330 and FL300, and moderate rime icing at 12,000 ft, 84 nm north.

One thing to read carefully: the server tested 138 of the 141 current SIGMETs against this point. The other three (two Central American volcanic-ash SIGMETs and one Fukuoka turbulence SIGMET) are published as a single position, not an area. The report lists them nearest first with their distance, the closest 1,786 nm southwest, and says that this is not an all-clear for them. It is also not an official flight briefing.
<!-- /answer -->

<!-- capture:jfk-station -->
<details>
<summary>🔍 Tool call & raw server output — <code>get_aviation_weather</code></summary>

**Call:**

```js
get_aviation_weather({
  station: "KJFK"
})
```

**The server returned** (verbatim — this is exactly what the MCP client receives):

````markdown
# Aviation Weather — New York/JF Kennedy Intl (KJFK)

## Hazards at this point

### SIGMETs

No SIGMET with a usable area contains this point (138 of 141 current SIGMETs tested).

- MHCC CENTRAL AMERICAN, VA, series 4 (nearest stated point 1,786 nm SW of this point)
- MHCC CENTRAL AMERICAN, VA, series B4 (nearest stated point 1,796 nm SW of this point)
- RJJJ FUKUOKA, TURB, series T01 (nearest stated point 5,158 nm NW of this point)

These could not be tested against this point. This is not an all-clear for them.

### G-AIRMETs

**TURB-HI (turbulence at or above FL180)** — G-AIRMET TANGO, MOD
**Altitude:** 18,000 ft (FL180)–36,000 ft (FL360)
**Snapshot valid:** 2026-11-28 21:00Z

## TAF — New York/JF Kennedy Intl (KJFK)

**Issued:** 2026-11-28 20:36Z
**Valid:** 2026-11-28 21:00Z to 2026-11-30 00:00Z

```
TAF KJFK 282036Z 2821/2924 27018G26KT P6SM BKN040 FM290000 26016G24KT P6SM FEW040 FM290800 27011KT P6SM SKC FM291600 24008KT P6SM FEW250 FM291900 18009KT P6SM SCT250
```

**Decoded (aviation units):**

- 2026-11-28 21:00Z to 2026-11-29 00:00Z, Initial: wind 270° at 18 kt, gusting 26 kt; visibility more than 6 SM; ceiling 4,000 ft (BKN)
- 2026-11-29 00:00Z to 08:00Z, FM (from): wind 260° at 16 kt, gusting 24 kt; visibility more than 6 SM; no ceiling
- 2026-11-29 08:00Z to 16:00Z, FM (from): wind 270° at 11 kt; visibility more than 6 SM; no ceiling
- 2026-11-29 16:00Z to 19:00Z, FM (from): wind 240° at 8 kt; visibility more than 6 SM; no ceiling
- 2026-11-29 19:00Z to 2026-11-30 00:00Z, FM (from): wind 180° at 9 kt; visibility more than 6 SM; no ceiling

## Latest METAR — KJFK

```
METAR KJFK 282251Z 25015KT 10SM FEW028 SCT040 SCT140 BKN180 BKN250 09/03 A2972 RMK SLP064 T00940033
```

## Pilot reports (PIREPs)

- **2026-11-28 23:11Z** — 43 nm NE, 16,000 ft, A320; turbulence LGT-MOD

```
000 UBUS31 KWBC 282325 PRCUS BDR UA /OV BDR/TM 2311/FL160/TP A320/TB CONS LGT OCNL MOD 160
```

- **2026-11-28 22:56Z** — 43 nm NE, 23,000 ft (FL230), BCS1; turbulence LGT

```
000 UBCT90 KWBC 282300 CT 282300 BDR UA /OV BDR/TM 2256/FL230/TP BCS1/TB CONS LGT 270-230
```

- **2026-11-28 22:50Z** — 10 nm NNW, BCS3

```
LGA UA /OV LGA/TM 2250/FLDURD/TP BCS3/RM LLWS +/-5KTS SHORT FINAL RWY 22
```

- **2026-11-28 22:49Z** — 42 nm SW, 33,000 ft (FL330), CRJ9; turbulence MOD

```
TTN UA /OV RBV/TM 2249/FL330/TP CRJ9/TB MOD
```

- **2026-11-28 22:38Z** — 68 nm N, 32,000 ft (FL320), B38M; turbulence LGT-MOD CHOP

```
POU UA /OV PWL/TM 2238/FL320/TP B38M/TB CONS LGT OCNL MOD CHOP 320
```

- **2026-11-28 22:21Z** — 39 nm NNE, 26,000 ft (FL260), A321; turbulence LGT CHOP

```
DXR UA /OV CMK/TM 2221/FL260/TP A321/TB CONS LGT CHOP 260-340/RM REPORTED BY MULTIPLE AIRCRAFT
```

- **2026-11-28 22:17Z** — 68 nm ENE, 32,000 ft (FL320), BCS3; turbulence LGT CHOP

```
JPX UA /OV HTO/TM 2217/FL320/TP BCS3/TB OCNL LGT CHOP
```

- **2026-11-28 22:16Z** — 47 nm ENE, 38,000 ft (FL380), A35K; turbulence NEG

```
FOK UA /OV CCC/TM 2216/FL380/TP A35K/TB NEG
```

- **2026-11-28 22:15Z** — 47 nm SE, 30,000 ft (FL300), CRJ7; turbulence MOD

```
JPX UA /OV HTO227061/TM 2215/FL300/TP CRJ7/TB MOD
```

- **2026-11-28 21:55Z** — 84 nm N, 12,000 ft, TBM9; icing MOD RIME

```
POU UA /OV IGN340025/TM 2155/FL120/TP TBM9/TA M10/IC MOD RIME
```

26 more within range, not shown.

---

*Data source: NOAA Aviation Weather Center (aviationweather.gov)*

*Times are UTC (Z). Wind is in knots, visibility in statute miles and heights in feet, whatever this server's unit setting.*

*This is not an official flight briefing. For flight planning, get a briefing from an official source: Flight Service (1-800-WX-BRIEF, 1800wxbrief.com) in the United States, or your national aeronautical briefing service.*
````

</details>
<!-- /capture:jfk-station -->

---

**A point instead of an airport:**

> **You:** Same question for downtown Denver, no airport in mind.

**Claude Code answered** (using `get_aviation_weather` with coordinates):

<!-- answer -->
Five G-AIRMETs cover that point: moderate icing from the freezing level to FL180, low-level wind shear, moderate turbulence above FL180, mountain obscuration, and moderate turbulence below FL180 from mountain wave. With no airport named, the server used the **nearest TAF airport, Buckley SFB (KBKF), 11 nm east** of the point, and says so. Its amended TAF is rough: wind 010° at 35 kt gusting 45 kt, visibility 0.5 SM in light snow, mist and fog, and a 1,500 ft ceiling. It turns to variable wind at 6 kt and more than 6 SM by 02:00Z to 03:00Z. The pilot reports bear that out, with moderate turbulence at 14,000 ft, 2 nm southeast. The one urgent report, 93 nm west-southwest near Aspen, is of low-level wind shear of 15 kt during the climb.
<!-- /answer -->

<!-- capture:denver-point -->
<details>
<summary>🔍 Tool call & raw server output — <code>get_aviation_weather</code></summary>

**Call:**

```js
get_aviation_weather({
  latitude: 39.7392,
  longitude: -104.9903
})
```

**The server returned** (verbatim — this is exactly what the MCP client receives):

````markdown
# Aviation Weather

## Hazards at this point

### SIGMETs

No SIGMET with a usable area contains this point (138 of 141 current SIGMETs tested).

- MHCC CENTRAL AMERICAN, VA, series B4 (nearest stated point 1,640 nm SSE of this point)
- MHCC CENTRAL AMERICAN, VA, series 4 (nearest stated point 1,669 nm SSE of this point)
- RJJJ FUKUOKA, TURB, series T01 (nearest stated point 4,210 nm NW of this point)

These could not be tested against this point. This is not an all-clear for them.

### G-AIRMETs

**LLWS (low-level wind shear)** — G-AIRMET TANGO
**Snapshot valid:** 2026-11-28 21:00Z
**Due to:** AIR SPEED LOSS OR GAIN OF 20KTS OR MORE BELOW 2000 FT AGL

**MT_OBSC (mountains obscured)** — G-AIRMET SIERRA
**Snapshot valid:** 2026-11-28 21:00Z
**Due to:** MTNS OBSC BY CLDS BR FG

**TURB-HI (turbulence at or above FL180)** — G-AIRMET TANGO, MOD, amended
**Altitude:** 18,000 ft (FL180)–45,000 ft (FL450)
**Snapshot valid:** 2026-11-28 21:00Z

**ICE (icing)** — G-AIRMET ZULU, MOD, amended
**Altitude:** from the freezing level (surface to 12,000 ft) up to 18,000 ft (FL180)
**Snapshot valid:** 2026-11-28 21:00Z
**Due to:** ICE

**TURB-LO (turbulence below FL180)** — G-AIRMET TANGO, MOD
**Altitude:** surface–18,000 ft (FL180)
**Snapshot valid:** 2026-11-28 21:00Z
**Due to:** MTN WAVE

## TAF — Buckley SFB (KBKF)

*Nearest TAF airport to this point: KBKF, 11 nm E of this point.*

**Issued:** 2026-11-28 21:42Z
**Valid:** 2026-11-28 21:00Z to 2026-11-29 23:00Z

```
TAF AMD KBKF 282142Z 2821/2923 01035G45KT 0800 -SN BR FG FEW006 SCT003 BKN015 OVC020 QNH2974INS BECMG 2902/2903 VRB06KT 9999 NSW SCT070 BKN120 QNH3006INS TX11/2818Z TNM04/2910Z
```

**Decoded (aviation units):**

- 2026-11-28 21:00Z to 2026-11-29 02:00Z, Initial: wind 010° at 35 kt, gusting 45 kt; visibility 0.5 SM; ceiling 1,500 ft (BKN); weather -SN BR FG
- 2026-11-29 02:00Z to 23:00Z, BECMG (becoming, by 2026-11-29 03:00Z): wind variable at 6 kt; visibility more than 6 SM; ceiling 12,000 ft (BKN); weather NSW

## Latest METAR — KBKF

```
METAR KBKF 282258Z 36021G26KT 10SM SCT025 BKN030 BKN039 BKN048 OVC060 01/M04 A2993 RMK AO2A PK WND 35034/52 SNE19RAB47E58 SLP119 P0000 T00071040
```

## Pilot reports (PIREPs)

- **2026-11-28 23:15Z** — 46 nm ENE, 14,000 ft, A21N; turbulence LGT-MOD

```
DEN UA /OV DEN070030/TM 2315/FL140/TP A21N/TB LGT-MOD TB 140-200
```

- **2026-11-28 23:15Z** — 93 nm WSW, 12,000 ft, PC12; **URGENT**

```
000 UBUS35 KWBC 282325 PIRUS ASE UUA /OV ASE330005/TM 2315/FL120/TP PC12/SK TOPS145/RM LLWS +/- 15KTS DURC
```

- **2026-11-28 23:13Z** — 79 nm NNE, 21,000 ft (FL210), SW4; icing TRC RIME

```
GXY UA /OV GLL032030/TM 2313/FL210/TP SW4/TA M22/IC TRACE RIME/RM ZDVWC-21
```

- **2026-11-28 23:05Z** — 77 nm ESE, 26,000 ft (FL260), A21N; turbulence MOD CHOP

```
LIC UA /OV HGO360015/TM 2305/FL260/TP A21N/TB OCNL MOD CHOP/RM MTN WAVE +/-20KTS ZDVWC-41
```

- **2026-11-28 23:05Z** — 58 nm SE, A21N; turbulence MOD

```
DEN UA /OV 50 SE DEN/TM 2305/FLDURD/TP A21N/TB MOD MTN WAVE/RM +/-20
```

- **2026-11-28 22:53Z** — 58 nm SSE, 6,200 ft, E55P

```
000 UBCO90 KWBC 282300 CO 282300 COS UA /OV COS/TM 2253/FL062/TP E55P/RM +/-7KTS FINAL RWY 31
```

- **2026-11-28 22:42Z** — 65 nm ENE, 11,000 ft, MU2; icing MOD MIXED

```
FMM UA /OV FMM/TM 2242/FL110/TP MU2/TA M03/IC MOD MX/RM -ZDVWC
```

- **2026-11-28 22:36Z** — 2 nm SE, 14,000 ft, B38M; turbulence MOD

```
DEN UA /OV DEN240015/TM 2236/FL140/TP B38M/TB MOD/RM 120-140
```

- **2026-11-28 22:23Z** — 49 nm NE, 20,000 ft (FL200), B38M; turbulence LGT CHOP

```
000 UBCO90 KWBC 282235 CO 282235 GXY UA /OV GLL113010/TM 2223/FL200/TP B38M/TB LGT CHOP /RM DURC-ZDVWC-21
```

- **2026-11-28 22:12Z** — 17 nm SE, 10,000 ft, B738; turbulence LGT CHOP; icing LGT MIXED

```
000 UBUS31 KWBC 282220 PRCUS DEN UA /OV 15S DEN/TM 2212/FL100/TP B738/TA M02/TB LGT CHOP/IC LGT MIXED
```

34 more within range, not shown.

---

*Data source: NOAA Aviation Weather Center (aviationweather.gov)*

*Times are UTC (Z). Wind is in knots, visibility in statute miles and heights in feet, whatever this server's unit setting.*

*This is not an official flight briefing. For flight planning, get a briefing from an official source: Flight Service (1-800-WX-BRIEF, 1800wxbrief.com) in the United States, or your national aeronautical briefing service.*
````

</details>
<!-- /capture:denver-point -->

---

**Features shown:** an airport named by its ICAO identifier, or no airport at all and the nearest TAF airport chosen and disclosed · SIGMETs and G-AIRMETs that contain the point, with an explicit not-an-all-clear line for advisories that could not be tested · decoded TAF beside the raw text · the airport's raw METAR · nearby PIREPs, urgent ones flagged · aviation units (knots, statute miles, feet) and UTC times whatever the unit setting.

<!-- capture-stamp -->
*Captured 2026-11-28 — raw output is live data and will differ when regenerated (`npm run examples`).*
<!-- /capture-stamp -->
