# Requests, Budgets and Caching

The rules that every upstream client keeps, for people and assistants who change the code. Read this before you add a
client, change a timeout, a retry or a cache entry.

- The user's view of the cache is in [.github/CACHING.md](../.github/CACHING.md), and the variables are in
  [CONFIGURATION.md](./CONFIGURATION.md#other-settings).
- How one module does it is in its row in [ARCHITECTURE.md](./ARCHITECTURE.md).
- The numbers of each cache entry, with the reasons, are the comments in `src/config/cache.ts`. They are not repeated
  here.

## The request seam

Every `axios.create` passes `adapter: withRequestDeadline()` (`src/utils/httpDeadline.ts`), and so does the config
constant of every direct `axios.get`-style call (the radar tile fetch, `RADAR_TILE_REQUEST_CONFIG`).
`tests/unit/http-deadline-wiring.test.ts` fails on either without it.

**Why it exists.** axios's own `timeout` is an inactivity timer. On the follow-redirects transport it never starts
behind a proxy that does not answer the `CONNECT`.

**The deadline**

- The wrapper races one wall-clock deadline at the merged config's `timeout` and rejects with axios's own `ECONNABORTED`
  / `timeout of <N>ms exceeded`, so no error mapper changes. Its timer is ref'd (G114).
- It also releases the proxy socket. On an `https:` request that `proxy-from-env` routes through a proxy, the wrapper
  passes `proxy: false` and a per-request tunnel agent (`src/utils/proxyTunnel.ts`) hooked on **its own** signal,
  because Node emits nothing on a request destroyed before it has a socket.
  `tests/integration/http-deadline-proxy.test.ts` asserts that the child exits and the proxy sees the socket close.

**The connect cut**

- A non-tunnelled `maxRedirects: 0` request with no caller agent gets a shared keep-alive agent with `timeout:
  CONNECT_TIMEOUT_MS` (5 s). Node replaces it with axios's request timeout once the socket connects, so it cuts the
  connect phase only.
- It works only on a request that has a timeout: the agent's timeout destroys nothing without axios's timeout listener.
  No client in `src/` uses follow-redirects and every one sets a timeout, so every non-tunnelled request gets the cut
  (`tests/unit/http-deadline-native-agent.test.ts`, `tests/integration/http-deadline-native-agent.test.ts`).
- A host that sends the wrong intermediate certificate is listed in `src/utils/missingIntermediate.ts` (one public
  certificate, one exact host, no added trust, never `ca` or a relaxed check) and gets an agent of its own with the same
  options.

**The one repeat**

- The seam repeats a request once when the server had closed the reused connection. Only a GET on the seam's shared
  agent, only `ECONNRESET` or `EPIPE` on a reused socket with no byte of an answer read (`request.res` absent and
  `bytesRead` unchanged; `error.response` does not prove it). It goes on a new connection, under the first try's timer,
  signal and budget, and the second result is final.
- It is not a retry of the service, so garnish clients keep it.
- **A client or feed that is rationed sets `repeatOnReset: false`**: both Nominatim clients, the Census geocoder, the
  Open-Meteo archive, both GeoSphere Austria readers, MET Malaysia's warnings, JMA's daily pages, and national CAP feeds
  with `requestsPerMinute` or `documentRefusalPauseMinutes`.

## Size limits and redirects

- Every `axios.create` (and `RADAR_TILE_REQUEST_CONFIG`) sets `maxRedirects: 0` and a measured `maxContentLength` named
  `<SERVICE>_MAX_RESPONSE_BYTES` beside it: at least 8 times the largest answer that the design sweep measured.
  `tests/unit/http-bounds-wiring.test.ts` fails on a site without both keys.
- Every mapper turns an oversize (`ERR_BAD_RESPONSE` plus a `maxContentLength` message, checked before the `response`
  branch) and a 3xx into fixed, non-retried text.
- The keyless garnish services build that text through `mapRequestFailure` (`src/utils/fixedTextErrorMapper.ts`), each
  with its own status rule in its own file. MET Norway and the keyed services keep their own mappers.
- The shared garnish reader (`src/utils/garnishJsonReader.ts`) is one such site. It takes the service's
  `<SERVICE>_MAX_RESPONSE_BYTES` as its `maxBytes` parameter, so the limit stays in the service's own module.

## The budget of one tool call

- Every request of one tool call settles within one budget: `max(API_TIMEOUT_MS, 55 s)` from dispatch
  (`src/utils/toolBudget.ts`, written by the `CallToolRequestSchema` dispatch). The wrapper clamps its deadline to the
  remainder. A request that starts with the budget spent rejects at once with the same `ECONNABORTED` (`timeout of 0ms
  exceeded`).
- MQTT never passes the seam, so `getLightningStrikes` reads the same budget and bounds its own waits. The shared
  connection keeps its own timer.
- A retry backoff is taken only when a retry can still run after it (`backoffFitsToolBudget`), else the ladder ends with
  its real error. A `RequestSpacer` wait that the remainder cannot cover reserves no slot.
- A shared request runs on a fresh budget of its own (`runWithFreshToolBudget`), so it never takes the deadline of the
  call that started it. Each caller waits on it for no longer than its own remainder, then gets that site's
  request-timeout answer (`budgetSpent`).
- **The `get_forecast` `auto` cascade** arms one ref'd timer at `METNO_BUDGET_RESERVE_MS` (8 s) before the budget ends
  (`src/handlers/forecastHandler.ts`). If NOAA or Open-Meteo has no core forecast by then, MET Norway starts beside it
  on the same budget and the first forecast wins. A primary failure inside those 8 s starts MET Norway (if not started)
  and waits on it. It does not share out time across `get_weather_summary` sections.
- **National CAP** answers at that point with the refresh's view so far (loaded warnings as copies, the rest counted
  unavailable). Its refresh always runs to its own 40 s.

## Rate budgets

- One `RequestSpacer` (`src/utils/requestSpacer.ts`) per upstream, built in the composition root and passed to every
  client of that upstream. It is per process. Nominatim's is shared by `NominatimService` and `GeocodingService`'s
  provider.
- It reserves each start slot synchronously before any `await` (G20). It spaces **starts**, not completions, so a slow
  or failed request never stalls the next.
- On every wake it checks the last *actual* start again against a monotonic clock (`performance.now`) and sleeps the
  remainder, so overdue timers delivered together after an event-loop stall still start one interval apart. The read,
  compare and record after each wake are one synchronous run (G20).
- A client with a spacer sets `repeatOnReset: false`, because the seam's repeat would start outside the spacing.

## Shared pulls

- Concurrent same-key pulls join in a `Map<string, Promise<T>>` **only** through `sharedPull`
  (`src/utils/sharedPull.ts`). It deletes the entry when the pull settles, so a rejected pull is never cached nor left
  behind.
- `tests/unit/shared-pull-wiring.test.ts` fails on any other use of such a map (two allowlisted `.has` reads keep the
  joining info logs). It scans `src/services/` only. The shared garnish reader holds its own map outside that scan, and
  `tests/unit/garnish-json-reader.test.ts` covers its join.

## Cache rules

- TTLs live in `CacheConfig.ttl.*` (`src/config/cache.ts`). Reuse an entry when the volatility matches (Google alerts
  reuse `alerts`). Add a named entry where you would write `Infinity` or a number.
- `tests/unit/cache-ttl-wiring.test.ts` fails on a numeric, literal-only or `Infinity` TTL at a `cache.set` call in
  `src/` (its allowlist is empty), and pins each rewired write to its own entry. It does not see a literal passed
  through a `pull(cacheKey, ttlMs, …)` wrapper.
- Cache the *table*, not the per-date slice, for anything derived from a bulk pull (normals).
- **A failure is never written.** A damaged or cut list is not written either, or is held only for minutes with its
  fault kept in the entry, so that no answer from it hides the fault or gives a ✅ (ECCC alerts, SLF, MET Malaysia,
  ECCC's river station list). Other station lists that are short are refused, or held for minutes and not hours, so that
  a whole one is seen soon.
- **Metadata entries never hold a reading** (G7). Age, staleness, choice, elevation and period are worked out on each
  call, never stored.
- **A source whose terms or rate limit forbid a repeat is held with `CACHE_ENABLED=false` too**: the MET Norway
  forecast, warning list and radar nowcast, SLF's bulletin, FOEN's river values and station list, and MET Malaysia's
  warnings. The times are in the `CACHE_ENABLED` row of [CONFIGURATION.md](./CONFIGURATION.md#cache).
- A conditional source has two times, freshness and retention. An old list never answers for a failed request.

### Entries with a condition

Where the time is not the whole rule. The entry name is that of `CacheConfig.ttl`.

- **Weather stations** (`stations`): an empty list is kept 15 minutes, and a damaged one is never written. The station
  list of an NWS office is asked for only after an empty list, one entry per office.
- **Open-Meteo forecast bodies** (`get_forecast`, marine, air quality, agriculture (parsed) and current conditions, each
  on its own entry): stored whole with their time of receipt. Ended local days are cut at read
  (`src/utils/pastDays.ts`), and one with no day left is a miss. An answer that was on its way over local midnight is
  not stored; neither is one whose time axis is empty, unreadable or out of order (`hasReusableTimeAxes`; agriculture's
  parsed answer excepted). An NWS forecast is stored whole too, and its ended hours and periods are left out at read
  (`withoutEndedPeriods`).
- **MET Norway forecast**: ended local days are counted from the local date in the last 200's `Date` header, with no
  early request.
- **MET Norway nowcast**: steps, age and how far ahead the first step starts (15 minutes at most) are tested per call.
- **`alerts`** also holds the Environment Agency flood warning list at a point, the NWS text products (`AFD`, `HWO`,
  `SRF`) of an office, NVE's lists and a region's avalanche days (only when every day was read), the Austrian and
  Italian bulletins, and a national CAP document whose index entry has no date. An NWS alert list with an unreadable
  entry is never written.
- **`capDocument`**: a national CAP document with a date, NVE's documents and MeteoAlarm's documents by link. Argentina
  always takes it. MeteoAlarm's Dutch list is kept only when every document was read and only until it is 3 hours old.
  The same holds for another country's short list, under a key of its own (`meteoalarm-list`), and the next call still
  asks for the full feed first.
- **MET Malaysia warnings**: `alerts`, never past the next certain end; `malaysiaWarningsHold` for a list in doubt or
  with a bulletin that is over. At most three requests a minute for each process, because the forecast shares the
  source's limit of four.
- **`slfBulletin`**: never past the next `endTime` or `nextUpdate`. `alerts` with the same limits when an entry could
  not be read or may have a higher level.
- **Austrian and Italian avalanche bulletins**: one entry per service (in the evening with AINEVA's two files), never
  past the next end of validity, not with `CACHE_ENABLED=false`. Never written: a file not read whole (cut, or with a
  damaged region number), one with a level that may be higher, or one whose bulletin for today could not be read.
- **South Tyrol station values**: the readings of the province on `measuredReadings`, its station list on
  `measuredStations`. The join is made on each call.
- **Trentino station values**: the station list on `measuredStations`, `measuredReadings` when it has fewer than 105
  stations; the newest values of one station on `measuredReadings`, "no reading" included.
- **`ecccStations`**: `ecccReading` instead when `unreadableRows` is over 0.
- **EA rain gauges**: the national list on `stations` (metadata only), a gauge's readings on `eaLatestReadings`.
- **`snotelData`, `droughtMonitor`**: the key carries the UTC date. A SNOTEL site with no data is cached as a null
  sentinel.
- **`effisFireDanger`**: `value` and `masked` only. An empty answer is never written.
- **`smhiRecent`, `smhiArchive`**: a 404 is cached as a null sentinel. **MeteoSwiss, DWD, RMI and CHMI**: a 403 or 404
  is never cached, and there is no sentinel.
- **Daily station values** (`stationHistoryRecent`, `stationHistoryClosed`): recent when the range or month ended in the
  last 60 days (GeoSphere Austria 183), else closed; DWD's `recent` and `historical` files go by their kind, and CHMI's
  files of the running and last month are recent. An RMI answer from the first UTC hour ends at 01:00, because it lacks
  yesterday. An empty Estonian answer is kept 10 minutes. The key of JMA's running month carries the date in Japan. The
  size limits of these caches are in the `CACHE_MAX_SIZE` row of CONFIGURATION.md, and the row counts under which a list
  is short or refused are in each service's row in ARCHITECTURE.md.
- **`geocoding`**: the other places of a name are keyed by the name, the chosen coordinates and the country code, "none"
  included. A failure is never written, so the next call asks again although the place is cached.
- **`normals`**: the whole table per location. Also on disk, Open-Meteo computed normals only, and complete 1991-2020
  bodies only; NCEI and ACIS are memory only.
- **Climate trend annual table** (`climate-trend-table`): the history rule on 31 December of the last complete year, or
  `recentHistorical` when any year is incomplete. Also on disk when every year is complete and the last year is closed
  (the `Infinity` time). A disk hit takes the same time in memory.

### The cache itself

- At max size, expired entries are swept first. A live entry is evicted (LRU) only if the cache is still full.
  `stats.evictions` counts live evictions only. Cleanup runs every 5 minutes.
- **Archive disk layer** (`src/services/archiveTableStore.ts`, `~/.weather-mcp/archive-cache/`): closed-period archive
  tables (normals and climate trend) survive a restart. **A disk entry is read only when it validates; an unreadable one
  is never replaced; the store is built only by the two entries, so no test or imported service reaches the real home
  directory.** An invalid entry is a miss and the next write replaces it. Bounds: 500 entries (oldest removed), 256 KiB
  per file; no expiry. Attached only when `CacheConfig.enabled` and `CacheConfig.diskEnabled` are both true
  (`WEATHER_ARCHIVE_DISK_CACHE`).

## Shutdown and uncaught errors

- One bounded, idempotent run (`src/server/shutdown.ts`) on stdin EOF, transport close, SIGTERM or SIGINT. Housekeeping
  timers are `unref()`'d, so they never hold the process. The analytics flush runs under its own deadline inside that
  budget and never sets the exit code.
- The HTTP entry (`src/http.ts`) uses the same coordinator with **SIGTERM and SIGINT only**, never stdin, which is at
  EOF from the first tick in a container started without `-i`. Its first step stops accepting connections
  (`server.close()`, forced after 400 ms).
- **Errors nothing caught** (`src/server/processGuards.ts`, both entries): an unhandled rejection is logged (class and
  code) and the process keeps running. An uncaught exception is logged, takes the same run, and exits 1 even when every
  step completes.
