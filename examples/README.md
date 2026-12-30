# Examples — real prompts, real output

Each file in this folder is a realistic session: a user prompt, the answer **Claude Code** gave, and — in collapsible blocks — the exact tool call and the **verbatim server output** behind it.

**How to read these honestly:** the conversational answers were written by Claude Code from this server's data (that's the product working as intended — an AI assistant turning tool output into a friendly reply). The raw server output in each `<details>` block is captured byte-for-byte over the real MCP protocol from `dist/index.js` and can be regenerated any time with `npm run build && npm run examples`. Weather is live data, so numbers reflect the capture date stamped at the bottom of each file. On 2026-12-25 the line spacing and list marks of the stored captures were updated offline to the server's current form; words and numbers are as captured. On 2026-12-30 the fire index lines of the Denver capture were replaced in the same way with the server's current text, because the old text rated the fire risk without a measurement.

## The scenarios

| Example | Location(s) | What it shows off |
|---|---|---|
| [Planning a weekend trip](./weekend-trip-planning.md) | Tokyo | Forecast by free-text city name, moon phase & twilight (`include_astronomy`), live radar with a committed snapshot, Japan Meteorological Agency warnings with Japanese names and English glosses |
| [A hazardous-weather day](./severe-weather-day.md) | Oklahoma City | One-call weather summary, full alert text (`detail: "full"`), animated radar |
| [A day on the water](./boating-and-marine.md) | Sydney | Marine forecast (waves, swell, currents), a measured reading from a nearby wave buoy, real-time lightning detection, metric units |
| [Traveling abroad](./international-travel.md) | Paris | Real airport station observations anywhere on earth (`source: "metar"`), European pollen levels |
| [River levels, four ways](./river-and-flood.md) | Memphis + Manaus + York + Toronto | US flood-stage gauges vs. Environment Agency observed levels in Great Britain vs. ECCC hydrometric stations in Canada (readings, no flood bands) vs. global modeled discharge — same tool, honest about the difference |
| [Wildfire season check-in](./wildfire-awareness.md) | Denver + Athens | US named incidents (containment, distance) vs. global satellite hotspots — plus NOAA's published fire indices vs. a server-computed Fosberg index, each labeled for what it is |
| [Aviation briefing](./aviation-briefing.md) | JFK + Denver | TAF and METAR for an airport or the nearest one, SIGMETs and G-AIRMETs over the point with honest not-an-all-clear lines, nearby pilot reports, aviation units and UTC times |
| [Can I see the aurora?](./space-weather.md) | Fairbanks + Hobart | Planetary Kp and NOAA's storm scale, a 3-day Kp outlook, the aurora chance overhead in either hemisphere, and whether it is dark there now |
| [Is it a good week to plant corn?](./agricultural-weather.md) | Ames, Iowa + Nairobi | Growing degree days against a crop's base, ET0 and precipitation, soil temperature and moisture by depth, in imperial or metric, all modelled |
| [Reaching into the past](./historical-climate.md) | Berlin 1945 + Chicago + Washington + New York | Historical archive back to 1940, climate normals & US record high/low for the date, official station-day records, and the observed climate trend since 1950 |
| [Saving your places](./saved-locations-workflow.md) | Lake Tahoe | Save a location once ("cabin"), then ask about it by name |

## Tool coverage

All 21 tools appear across these examples:

| Tool | Shown in |
|---|---|
| `get_forecast` | [trip planning](./weekend-trip-planning.md), [saved locations](./saved-locations-workflow.md) |
| `get_current_conditions` | [international travel](./international-travel.md) (METAR), [historical & climate](./historical-climate.md) (normals + records), [wildfire](./wildfire-awareness.md) (fire weather, both paths) |
| `get_alerts` | [severe weather](./severe-weather-day.md), [trip planning](./weekend-trip-planning.md) (JMA, Japan) |
| `get_historical_weather` | [historical & climate](./historical-climate.md) |
| `get_weather_summary` | [severe weather](./severe-weather-day.md) |
| `check_service_status` | below on this page |
| `search_location` | [saved locations](./saved-locations-workflow.md) |
| `get_air_quality` | [international travel](./international-travel.md) (pollen), [wildfire](./wildfire-awareness.md) (smoke) |
| `get_marine_conditions` | [boating](./boating-and-marine.md) |
| `get_weather_imagery` | [trip planning](./weekend-trip-planning.md) (with snapshot), [severe weather](./severe-weather-day.md) |
| `get_lightning_activity` | [boating](./boating-and-marine.md) |
| `get_river_conditions` | [rivers & flood](./river-and-flood.md) (US, Great Britain, Canada and global paths) |
| `get_wildfire_info` | [wildfire](./wildfire-awareness.md) (both the NIFC and FIRMS paths) |
| `get_aviation_weather` | [aviation briefing](./aviation-briefing.md) (station and point paths) |
| `get_space_weather` | [space weather](./space-weather.md) (northern and southern hemispheres) |
| `get_agricultural_weather` | [agricultural weather](./agricultural-weather.md) (corn in Iowa, metric Nairobi) |
| `get_climate_trend` | [historical & climate](./historical-climate.md) (New York since 1950) |
| `save_location`, `list_saved_locations`, `get_saved_location`, `remove_saved_location` | [saved locations](./saved-locations-workflow.md) |

## Bonus: are the core weather APIs up?

`check_service_status` checks whether NOAA and Open-Meteo are reachable, and lists the specialist upstreams it does not check — handy when a tool errors:

<!-- capture:service-status -->
<details>
<summary>🔍 Tool call & raw server output — <code>check_service_status</code></summary>

**Call:**

```js
check_service_status({})
```

**The server returned** (verbatim — this is exactly what the MCP client receives):

````markdown
# Weather API Service Status

**Check Time:** Dec 17, 2026, 10:55 PM

## Server Version

- **Installed Version:** 1.89.1
- **Latest Release:** https://github.com/weather-mcp/weather-mcp/releases/latest
- **Changelog:** https://github.com/weather-mcp/weather-mcp/blob/main/CHANGELOG.md
- **Upgrade Instructions:** https://github.com/weather-mcp/weather-mcp#upgrading

*Tip: To run the newest version, use `npx -y @dangahagan/weather-mcp@latest` in your MCP config. For the container image, run `docker pull ghcr.io/weather-mcp/weather-mcp:latest`. Then restart your MCP client, or recreate the container if it runs as a service.*

## NOAA Weather API (Forecasts & Current Conditions)

- **Status:** ✅ Answered normally
- **Message:** NOAA Weather API answered normally (HTTP 200)
- **Status Page:** https://weather-gov.github.io/api/planned-outages
- **Coverage:** United States locations only

## Open-Meteo API (Historical Weather Data)

- **Status:** ✅ Answered normally
- **Message:** Open-Meteo API answered normally (HTTP 200)
- **Status Page:** https://open-meteo.com/en/docs/model-updates
- **Coverage:** Global (worldwide locations)

## Cache Statistics

- **Cache Status:** ✅ Enabled
- **Overall Hit Rate:** 0.0%
- **Total Cache Hits:** 0
- **Total Cache Misses:** 0
- **Total Requests:** 0

### NOAA Service Cache
- Entries: 0 / 1000
- Hit Rate: 0.0%
- Hits: 0
- Misses: 0
- Evictions: 0

### Open-Meteo Service Cache
- Entries: 0 / 1000
- Hit Rate: 0.0%
- Hits: 0
- Misses: 0
- Evictions: 0

*Cache reduces API calls and improves performance for repeated queries.*

## Overall Status: ✅ NOAA and Open-Meteo Reachable

Both checked services answered. This confirms they are reachable; it does not confirm that every request will succeed.

**Not checked by this tool:** NOAA river gauges (NWPS); NOAA NCEI; Aviation Weather Center METAR; Open-Meteo (forecast, air quality, marine, flood, ensemble, seasonal and geocoding hosts); Census.gov geocoder; Nominatim (OpenStreetMap); MET Norway; NVE avalanche, landslide and flood warnings; SLF avalanche bulletin; Avalanche bulletins of Austria and Italy (the Alps); MeteoAlarm; MSC GeoMet; JMA; NDMA SACHET, PAGASA, BMKG, SMN-CONAGUA, IDEAM, NCM, MetService, INMET, SMN Argentina, TMD, Solomon Islands Meteorological Service, TCI Emergency Alerts, Botswana Department of Meteorological Services, National Meteorological Service of Belize, Météo Madagascar, NiMet, IMN, INAMHI, IMHPA, DMH-DINAC, Libyan National Meteorological Center, Qatar Civil Aviation Authority, Bahrain Meteorological Directorate, Tanzania Meteorological Authority, Cameroon National Meteorology Department, Egyptian Meteorological Authority, INDOMET and Office National de la Météorologie (Algeria); Google Weather; Google Pollen; Environment Agency; NIFC; NASA FIRMS; NASA GIBS; RainViewer; Blitzortung; RCC ACIS; NOAA Storm Prediction Center; NOAA CO-OPS (Tides & Currents); NOAA NDBC buoys; NOAA National Hurricane Center; NOAA Climate Prediction Center and NWS map services; US Drought Monitor; USDA NRCS SNOTEL; NOAA Space Weather Prediction Center; Copernicus EFFIS; WSV PEGELONLINE; Hub'Eau (France); SMHI river flow (Sweden); IMOS/AODN wave buoys; NEA Singapore (data.gov.sg); MET Malaysia (data.gov.my); SMHI station history and readings; MeteoSwiss station history and readings; FMI station history and readings; DMI station readings; GeoSphere Austria station history and readings; DWD station history and readings; ARSO station readings (Slovenia); CHMI station history, readings and river gauges (Czechia); LVĢMC station readings and river levels (Latvia, data.gov.lv); FOEN river and lake gauges (Switzerland); RMI station history and readings (Belgium); EUMETNET MeteoGate station readings (Netherlands, Norway). A failure in one of these is not diagnosable here.
````

</details>
<!-- /capture:service-status -->

## Regenerating

```bash
npm run build && npm run examples
```

`scripts/capture-examples.mjs` spawns the built server as a real MCP stdio subprocess, replays the manifest of tool calls, and splices fresh output into these files between `<!-- capture:* -->` markers — the surrounding prose is never touched. The saved-locations scenario runs against a scratch `HOME`, so it never touches your real `~/.weather-mcp/locations.json` (the one edit made to that scenario's otherwise-verbatim output: the scratch path is rewritten to `~`, which is what the path looks like on a real install).

**About imagery links:** the radar URLs inside captured output expire — RainViewer retains only ~2 hours of frames — and a tile renders blank where there is no precipitation and also where there is no radar, since radar tiles are transparent precipitation overlays. So the imagery examples also commit a PNG snapshot (`images/`): the capture script downloads the radar tile and composites it onto an OpenStreetMap base layer (four z+1 tiles stitched, pure-JS via the `pngjs` devDependency) so the echoes have geography under them, and warns if the overlay looks echo-free so a rain-free snapshot never ships unnoticed. Verify the image visually after regenerating. Committed snapshots carry attribution: radar © RainViewer, base map © OpenStreetMap contributors. The server output itself now includes an **interactive map** link (RainViewer live map / NASA Worldview) for the layered, animated browser view.

In the two radar captures of 18 December 2026, the coverage line, the note about blank tiles and the disclaimer were changed by hand after the capture, because the captured text called the radar global and a blank tile dry. The captures do not have the age that the server now gives beside the time of a frame. The next capture run brings all of the current text.

**About the Japanese alerts capture:** Japan Meteorological Agency warnings render with their Japanese name and English gloss only while something is in force. If Tokyo is quiet when you regenerate, the script prints a `⚠️` warning and still counts the capture as a success, because a quiet day is a true answer. Re-run on another day, or rewrite the trip example's alerts answer to say that nothing was in force.

<!-- capture-stamp -->
*Captured 2026-12-18 — raw output is live data and will differ when regenerated (`npm run examples`).*
<!-- /capture-stamp -->
