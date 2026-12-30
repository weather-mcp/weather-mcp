Source: Estonian Environment Agency (Keskkonnaagentuur), open data interface (`https://keskkonnaandmed.envir.ee`), CC BY 4.0. Recorded on 2026-12-30, at about 17:20Z.

- `stations.json`: from `f_kliima_jaam_vaatlus`, the query of `ESTONIAN_DAILY_STATION_PARAMS`. The answer has one row for each period of each value, so equal rows were cut to one.
- `voru-temperature-2026-11-to-12.json`, `voru-precip-2026-11-to-12.json`: from `f_kliima_paev`, every row of the answer for Võru (AJVORU01), November and December 2026. Many days of November have two amounts: the first one and the one published on 7 December.

All other bodies in the tests are made (`tests/helpers/estonianDailyFixture.ts`).
