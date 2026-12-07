# climate-trend fixtures

`nyc-era5-annual.json`: 76 annual rows (1950-2025) for New York City, from the Open-Meteo archive
(`archive-api.open-meteo.com`, `models=era5`, 40.71,-74.01, daily `temperature_2m_mean` and
`precipitation_sum`, `timezone=GMT`), captured 2026-12-06. The annual reduction (mean of daily means,
sum of daily totals, complete years only) is by the design's `stats.py`. Never hand-edited.
