Source: Royal Meteorological Institute of Belgium (RMI), the official source of the raw data, open data platform (https://opendata.meteo.be/), layer `aws:aws_1day`, free reuse with RMI named. Recorded on 2026-12-28 between 23:24 and 23:25Z.

- `week.json`: the whole answer for 22 to 28 December 2026, all 14 stations and all columns. The rows of the 28th are of a day that was not over.
- `december.json`: the answer for four stations (6447 Uccle, 6477 Diepenbeek, 6484 Buzenol, 10101002 De Haan) with the columns that the server asks for, cut to the rows from 1 December 2026 on. Each row is whole. The three counts at the end were changed to the number of rows, and each row but the first starts a new line.
- `cut.json`: the whole answer to a request with `count=30` and no dates. It holds the oldest 30 of 110,122 rows, so it is a cut answer.

The station list is `../rmi-observations/stations.json`. All other bodies in the tests are made (`tests/helpers/rmiDailyFixture.ts`).
