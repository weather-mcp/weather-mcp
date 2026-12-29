Source: Finnish Meteorological Institute, open data WFS (`https://opendata.fmi.fi/wfs`), stored query `fmi::observations::weather::daily::multipointcoverage`, CC BY 4.0. Recorded on 2026-12-29 between 05:42 and 05:46Z.

- `december-2026.xml`: the whole answer for a box around Helsinki, 19 to 28 December 2026, seven stations. The amounts of the 28th were not published yet.
- `june-1995.xml`: the whole answer for four station numbers, 1 to 10 June 1995. Three of them have data.
- `kaisaniemi-1944.xml`: the whole answer for Helsinki Kaisaniemi, 25 December 1944 to 10 January 1945. The times are negative.
- `national-2026-12-26.xml`: the answer for the whole country on 26 December 2026, 241 stations. The block `sam:sampledFeature` (names in other forms, regions), which the parser does not read, was cut out. All else is byte for byte.
- `exception.xml`: the whole body of a 400 answer, to a range that was too long.

All other bodies in the tests are made (`tests/helpers/fmiDailyFixture.ts`).
