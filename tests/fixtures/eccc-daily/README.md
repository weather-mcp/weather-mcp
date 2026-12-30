Data Source: Environment and Climate Change Canada. Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada. Licence: `https://eccc-msc.github.io/open-data/en/licence/`. Recorded from MSC GeoMet (`https://api.weather.gc.ca`) on 2026-12-30 between 17:19 and 17:40Z.

- `stations.json`: `climate-stations`, with the eight fields that are asked for. The answer had 8,424 stations; the entries here are some of them, unchanged, and `numberMatched` and `numberReturned` still say 8,424.
- `toronto-2026-11.json`: `climate-daily`, station 6158355, November 2026. One day is missing (`M`).
- `midhurst-1985-07.json`: station 6115099, July 1985, with an estimated low (`E`), a trace (`T`), an uncertain amount (`C`) and the sum of two days after it (`A`).
- `halifax-1960-01.json`: station 8202200, January 1960, with six traces.

Of the links, only `self` was kept. All other bodies in the tests are made (`tests/helpers/ecccDailyFixture.ts`).
