Source: Deutscher Wetterdienst (DWD), Climate Data Center, `observations_germany/climate/daily/kl`, CC BY 4.0. Recorded on 2026-12-28 between 23:03 and 23:09Z. The text files are Windows-1252, and the value tables and station list have CRLF line ends: read them as bytes.

- `stations.txt`: the heading and the rows of the station list within 25.5 km of Berlin, Munich, Donaueschingen, Garmisch-Partenkirchen, Hohenpeißenberg, Konstanz and Passau. The spaces at the end of each row are cut.
- `index-rows.html`: the page of the folder `historical`, cut to the files of those stations. The page is whole at both ends.
- `recent-00433-*.txt`, `historical-00433-*.txt`, `historical-00435-*.txt`: the value table, the table of places and the table of hours out of the zip files of Berlin-Tempelhof and Berlin-Zehlendorf. The value tables are cut to some days, and the tables of hours to the elements TXK, TNK, RSK and RSKF. Each row is whole.
- `recent-00011.zip`: the whole file of the days 2025-06-26 to 2026-12-27 of Donaueschingen (Landeplatz), a station that measures only wind.

All other station files in the tests are made (`tests/helpers/dwdDailyFixture.ts`).
