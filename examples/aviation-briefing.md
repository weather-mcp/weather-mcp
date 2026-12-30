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

No SIGMET with a usable area contains this point (122 of 123 current SIGMETs tested).

- Region NZZC NEW ZEALAND, ICE, series 1 (nearest stated point 8,020 nm WSW of this point)

These could not be tested against this point. This is not an all-clear for them.

### G-AIRMETs

**TURB-HI (turbulence at or above FL180)** — G-AIRMET TANGO, MOD

- **Altitude:** 18,000 ft (FL180)–25,000 ft (FL250)
- **Snapshot valid:** 2026-12-18 03:00Z

## TAF — New York/JF Kennedy Intl (KJFK)

- **Issued:** 2026-12-18 02:39Z
- **Valid:** 2026-12-18 03:00Z to 2026-12-19 06:00Z

```
TAF KJFK 180239Z 1803/1906 24011KT P6SM FEW035 FEW250 FM180400 25008KT P6SM SCT250 FM180700 29006KT P6SM SCT250 FM181500 26008KT P6SM FEW035 FEW250 FM181900 27012KT P6SM FEW035 SCT070 FM190200 29011KT P6SM FEW250
```

**Decoded (aviation units):**

- 2026-12-18 03:00Z to 04:00Z, Initial: wind 240° at 11 kt; visibility more than 6 SM; no ceiling
- 2026-12-18 04:00Z to 07:00Z, FM (from): wind 250° at 8 kt; visibility more than 6 SM; no ceiling
- 2026-12-18 07:00Z to 15:00Z, FM (from): wind 290° at 6 kt; visibility more than 6 SM; no ceiling
- 2026-12-18 15:00Z to 19:00Z, FM (from): wind 260° at 8 kt; visibility more than 6 SM; no ceiling
- 2026-12-18 19:00Z to 2026-12-19 02:00Z, FM (from): wind 270° at 12 kt; visibility more than 6 SM; no ceiling
- 2026-12-19 02:00Z to 06:00Z, FM (from): wind 290° at 11 kt; visibility more than 6 SM; no ceiling

## Latest METAR — KJFK

```
METAR KJFK 180351Z 25009KT 10SM BKN210 BKN250 03/M02 A3012 RMK AO2 SLP199 T00331022
```

## Pilot reports (PIREPs)

- **2026-12-18 03:16Z** — 60 nm NW, 20,000 ft (FL200), CRJ9; turbulence MOD

```
MGJ UA /OV HUO/TM 0316/FL200/TP CRJ9/TB MOD
```

- **2026-12-18 02:53Z** — 57 nm WSW, 21,000 ft (FL210), A21N; turbulence MOD CAT

```
000 UBNJ90 KWBC 180300 NJ 180300 TTN UA /OV ARD/TM 0253/FL210/TP A21N/TB MOD CAT 210-230/RM FL200-240
```

- **2026-12-18 02:46Z** — 98 nm NW, 24,000 ft (FL240), E75S; turbulence LGT CAT

```
000 UBPA90 KWBC 180255 PA 180255 AVP UA /OV LVZ030020/TM 0246/FL240/TP E75S/TB CONS LGT CAT
```

- **2026-12-18 02:26Z** — 49 nm WNW, 24,000 ft (FL240), CRJ9; turbulence MOD CAT

```
SMQ UA /OV BWZ/TM 0226/FL240/TP CRJ9/TB MOD CAT 220-240
```

- **2026-12-18 02:12Z** — 45 nm W, 20,000 ft (FL200), CRJ7; turbulence MOD CAT

```
SMQ UA /OV SBJ/TM 0212/FL200/TP CRJ7/TB MOD CAT 180-200
```

- **2026-12-18 02:09Z** — 95 nm WNW, 25,000 ft (FL250), A21N; turbulence MOD CHOP

```
000 UBPA90 KWBC 180215 PA 180215 AVP UA /OV LVZ/TM 0209/FL250/TP A21N/TB MOD CHOP 200-250
```

- **2026-12-18 01:56Z** — 62 nm WNW, 23,000 ft (FL230), A21N; turbulence MOD

```
000 UBUS31 KWBC 180205 PRCUS AVP UA /OV LVZ126033/TM 0156/FL230/TP A21N/TB MOD
```

- **2026-12-18 01:50Z** — 86 nm N, 30,000 ft (FL300), CRJ9; turbulence NEG

```
POU UA /OV IGN350025/TM 0150/FL300/TP CRJ9/TB NEG
```

- **2026-12-18 01:32Z** — 78 nm WSW, 20,000 ft (FL200), E75S; turbulence MOD CHOP

```
PTW UA /OV PTW120010/TM 0132/FL200/TP E75S/TB MOD CHOP
```

- **2026-12-18 01:18Z** — 49 nm WNW, 19,000 ft (FL190), B788; turbulence LGT-MOD CHOP

```
SMQ UA /OV BWZ/TM 0118/FL190/TP B788/TB LGT-MOD CHOP 190-210
```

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

No SIGMET with a usable area contains this point (122 of 123 current SIGMETs tested).

- Region NZZC NEW ZEALAND, ICE, series 1 (nearest stated point 6,801 nm SW of this point)

These could not be tested against this point. This is not an all-clear for them.

### G-AIRMETs

**LLWS (low-level wind shear)** — G-AIRMET TANGO

- **Snapshot valid:** 2026-12-18 03:00Z
- **Due to:** AIR SPEED LOSS OR GAIN OF 20KTS OR MORE BELOW 2000 FT AGL

**TURB-LO (turbulence below FL180)** — G-AIRMET TANGO, MOD

- **Altitude:** surface–18,000 ft (FL180)
- **Snapshot valid:** 2026-12-18 03:00Z
- **Due to:** MTN WAVE

**TURB-HI (turbulence at or above FL180)** — G-AIRMET TANGO, MOD

- **Altitude:** 24,000 ft (FL240)–38,000 ft (FL380)
- **Snapshot valid:** 2026-12-18 03:00Z
- **Due to:** MTN WAVE

## TAF — Buckley SFB (KBKF)

*Nearest TAF airport to this point: KBKF, 11 nm E of this point.*

- **Issued:** 2026-12-18 02:30Z
- **Valid:** 2026-12-18 02:00Z to 2026-12-19 07:00Z

```
TAF AMD KBKF 180230Z 1802/1907 31015G35KT 9999 SKC 520009 520901 QNH3012INS BECMG 1805/1806 VRB06KT 9999 SKC QNH3016INS TX06/1822Z TNM04/1814Z
```

**Decoded (aviation units):**

- 2026-12-18 02:00Z to 05:00Z, Initial: wind 310° at 15 kt, gusting 35 kt; visibility more than 6 SM; no ceiling
- 2026-12-18 05:00Z to 2026-12-19 07:00Z, BECMG (becoming, by 2026-12-18 06:00Z): wind variable at 6 kt; visibility more than 6 SM; no ceiling

## Latest METAR — KBKF

```
METAR KBKF 180258Z 29013G21KT 10SM FEW100 FEW140 03/M17 A3013 RMK AO2A SLP201 T00271169 52027
```

## Pilot reports (PIREPs)

- **2026-12-18 02:57Z** — 13 nm SSE, 6,200 ft, E55P; **URGENT**

```
000 UBCO91 KWBC 180305 CO 180305 APA UUA /OV APA170001/TM 0257/FL062/TP E55P/RM LLWS +/-10KTS SHORT FINAL RY 35R
```

- **2026-12-18 02:52Z** — 70 nm W, 29,900 ft (FL299), UAL2323; turbulence LGT CHOP

```
ARP UAL2323 3947N 10631W 0252 F299 336/128KT TB OCNL LGT CHOP IC
```

- **2026-12-18 02:34Z** — 19 nm WSW, 21,200 ft (FL212), UAL540; turbulence LGT CHOP

```
ARP UAL540 3937N 10522W 0234 F212 TB CONT LGT CHOP OCNL MOD CHOP IC
```

- **2026-12-18 02:27Z** — 15 nm SSE, 6,600 ft, FA7X; **URGENT**

```
000 UBUS35 KWBC 180235 PIRUS APA UUA /OV APA170003/TM 0227/FL066/TP FA7X/RM LLWS +/-5-10KTS ON FINAL RY 35R
```

- **2026-12-18 01:33Z** — 50 nm SSE, 10,000 ft, C340; turbulence LGT-MOD CHOP

```
COS UA /OV BRK055008/TM 0133/FL100/TP C340/TB LGT-MOD CHOP
```

- **2026-12-18 01:32Z** — 63 nm SW, 26,000 ft (FL260), B738; turbulence LGT CHOP

```
ASE UA /OV DBL110060/TM 0132/FL260/TP B738/TB LGT CHOP/RM ZDVWC-26
```

- **2026-12-18 01:27Z** — 45 nm SSW, 16,000 ft, B738; turbulence MOD-SEV; **URGENT**

```
000 UBUS35 KWBC 180135 PIRUS DEN UUA /OV DEN200055/TM 0127/FL160/TP B738/TB MOD-SEV 160-170/RM NO INJURIES NO DAMAGE
```

- **2026-12-18 01:26Z** — 30 nm SSW, 34,000 ft (FL340), E75L; turbulence LGT

```
COS UA /OV BRK300030/TM 0126/FL340/TP E75L/TB LGT/RM MTW +/-10KT ZDVWC-29
```

- **2026-12-18 01:15Z** — 47 nm SE, 15,000 ft, B738; turbulence MOD

```
000 UBCO90 KWBC 180125 CO 180125 DEN UA /OV DEN140040/TM 0115/FL150/TP B738/TB CONT MOD 130-150
```

- **2026-12-18 01:10Z** — 22 nm NNE, 14,500 ft, B737; turbulence MOD

```
DEN UA /OV DEN320020/TM 0110/FL145/TP B737/TB MOD 175-145
```

4 more within range, not shown.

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
*Captured 2026-12-18 — raw output is live data and will differ when regenerated (`npm run examples`).*
<!-- /capture-stamp -->
