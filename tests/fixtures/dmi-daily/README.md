Source: Danish Meteorological Institute (DMI), open data API (`https://opendataapi.dmi.dk/v2`), CC BY 4.0. Recorded on 2026-12-30 between 01:38 and 01:47Z.

- `stations-2024-05-to-2025-05.json`: from `climateData/…/station/items` for 1 May 2024 to 1 May 2025, active stations. Cut to the stations between 9.6° and 13° E, a few others, five of Greenland and Tórshavn, without most of the manual snow stations, and to the fields that the parser reads. All entries of a station are kept.
- `stations-2026-12.json`: the same for 30 December 2026, cut in the same way.
- `hourly-*.json` from `metObs/…/observation/items` and `daily-*.json` from `climateData/…/stationValue/items`, every row of each answer, without `id`, `geometry`, `created` and `timeResolution`:
  - `high`, `low`: Landbohøjskolen (06186), 20 to 29 December 2026. `precip`: Botanisk Have (05735), the same days. The daily files also have the 30th, which had only just begun.
  - `dst`: 06186, 28 to 30 March 2026, with the change to summer time.
  - `ny`: 06186, 30 December 2024 to 2 January 2025.
  - `nuuk`: Nuuk (04250), 29 December 2025 to 3 January 2026, highs.

All other bodies in the tests are made (`tests/helpers/dmiDailyFixture.ts`).
