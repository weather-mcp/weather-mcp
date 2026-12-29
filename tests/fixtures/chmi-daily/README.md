Source: Czech Hydrometeorological Institute (ČHMÚ), open data server (https://opendata.chmi.cz/meteorology/climate/), CC BY 4.0. Recorded on 2026-12-28 between 23:21 and 23:25Z; `libus-TMI.csv` and `precipitation-page.html` on 2026-12-29 at 05:28Z. All files are cut: whole rows or lines were left out, and what is here is as published.

- `places.json` (`historical/metadata/meta1.json`): 47 of 5,576 rows, all places of nine stations, among them the two rows with no height.
- `libus-202612.json` (`recent/data/daily/`): Praha, Libuš, December 2026, the quantities `TMA`, `TMI`, `TMInoc` and `SRA`. The last day is the 26th.
- `libus-TMA.csv`, `libus-TMI.csv`, `libus-SRA.csv` (`historical_csv/data/daily/`): Praha, Libuš, 1 to 3 January 1971, 1 to 10 June 2025 and 22 to 31 December 2025.
- `temperature-page.html`, `precipitation-page.html`, `month-page.html`: the folder pages with the lines of those stations alone.

The helper `tests/helpers/chmiDailyFixture.ts` adds made rows and lines, far from the country, up to the smallest counts that the server accepts. Every other body in the tests is made.
