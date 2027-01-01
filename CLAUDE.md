# CLAUDE.md - AI Assistant Guide for Weather MCP Server

Context and rules for AI assistants working with this codebase. It is loaded into every session, so it holds only what a
person needs before any change. The detail is in `docs/`: `TOOL_CONTRACTS.md` (per tool), `ARCHITECTURE.md` (per module) and
`REQUESTS_AND_CACHING.md` (requests, budgets, cache).

## Project Overview

**Weather MCP Server** is a Model Context Protocol (MCP) server providing weather data from NOAA, Open-Meteo, and a set of other keyless public APIs. It works worldwide, with the best available authority per country.

- **Language:** TypeScript (Node.js)
- **Version:** 1.153.0 (Production Ready)
- **License:** MIT
- **MCP SDK:** `@modelcontextprotocol/sdk` (see `package.json` for the pinned range)
- **Data model:** zero-cost, zero-key by default — every tool works without any API key; a few optional keys extend coverage (see [Configuration](#configuration))
- **Entries:** `weather-mcp` (stdio, `src/index.ts`) and `weather-mcp-http` (Streamable HTTP behind OAuth, `src/http.ts`, for self-hosters; `docs/REMOTE_HOSTING.md`). The HTTP entry adds no tool and changes no weather output; it is a second way to reach the same factory. Its callers are remote, so error text and saved-location output carry no host path and no runtime error text (`src/utils/callerAudience.ts`)

## Architecture

### Core Components

The annotated map, one row per module, is in `docs/ARCHITECTURE.md`. It is about 300 KB, so read it by row,
never whole. **Before you change a module, read its row**: `grep -n '<module>.ts' docs/ARCHITECTURE.md`
(a row can continue on the lines below it). The row states the module's bounds, its failure posture and
what must stay true. A new module needs a row there, or `./scripts/check-doc-versions.sh` fails.

```
src/
├── index.ts     # Stdio entry point
├── http.ts      # Streamable HTTP entry (weather-mcp-http)
├── server/      # createWeatherServer() factory (TOOL_DEFINITIONS, dispatch), prompts, HTTP app, OAuth, shutdown, process guards
├── handlers/    # One handler per MCP tool, plus the sections and lines a tool adds to its answer
├── services/    # External API clients (one per upstream), the saved-location store and the archive disk cache
├── types/       # One file per upstream response shape (all fields optional for third-party JSON)
├── data/        # Generated, committed data artifacts; never hand-edited
├── utils/       # Shared utilities; prefer pure, I/O-free modules here
├── config/      # Cache TTLs, units, tool presets, default location, HTTP entry, optional keys, the only `.env` loader
├── analytics/   # Opt-in usage analytics client (off by default, no default endpoint)
├── sources/     # Reviewed definitions of weather products, for offline contributor commands; the server does not import it
├── vendor/      # Third-party code transcribed in, with upstream licence and provenance
└── errors/      # Custom error hierarchy; ApiServiceName is a closed union
```

### Design Patterns

1. **Handler Pattern:** Each MCP tool has a dedicated handler function in `src/handlers/`
2. **Service Layer:** API clients are abstracted into service classes with retry logic
3. **Validation First:** All user inputs validated before processing (see `src/utils/validation.ts`)
4. **Caching Strategy:** LRU cache with TTL based on data volatility (see `src/config/cache.ts`)
5. **Error Hierarchy:** Custom error classes for different failure scenarios
6. **Three-layer split for computed features:** service fetches → pure zero-I/O util computes → handler renders. The pure module owns constants; the service imports them from the util, never the reverse (e.g. `COMPARISON_MODELS`, `ENSEMBLE_MODEL`)
7. **Route by country, not by bounding box, for jurisdictional data** (alerts, wildfire): `NominatimService.reverseCountry` resolves the country once; saved/geocoded locations carry `country_code` through `ResolvedLocation` and skip the lookup (alerts also route to the national CAP feeds ahead of Google). US station sources (normals, the records station, observed days) read the resolved country too; raw coordinates pass on the box alone
8. **A rendered coverage claim needs both signals — country *and* geography.** OSM resolves every US territory to `us` at country zoom, so a country set alone cannot tell Puerto Rico (gauged) from Guam (not), and `isInUS` alone cannot tell the US from Toronto. `get_river_conditions` requires both. Promoting a routing heuristic to a claim the user reads also inherits every edge it was previously allowed to get wrong, so widen the boxes to the jurisdiction's real extent when you do it (`src/utils/geography.ts`, GOTCHAS G53). A failed country lookup supplies no country, so a box alone backs no coverage claim: the US authority still answers, and its empty answer is disclosed as unconfirmed (`get_wildfire_info` NIFC, `get_river_conditions` NWPS). A national section shows only on a positive country test; a box is a request filter, never a claim (exceptions, which claim no country: US sections for raw coordinates, and the Australian wave buoy)
9. **The HTTP entry's stage stack is ordered, and the order is the security model.** `src/server/httpApp.ts` builds: `GET /healthz` (constant body) → host-header validation → `mcpAuthMetadataRouter` (unauthenticated) → on the MCP route, every method: access log → missing-token classifier → `requireBearerAuth` → `POST` only: `express.json` with a 256 KB limit (`readJsonBody`) → a refusal (400) of more than 10 `tools/call` messages in one body → a fresh `Server` and stateless transport per request, given the parsed body or `null`, never `undefined` (the SDK would then read the request itself, past both limits) → any other method 405 → a final error handler, so express never prints `err.stack`. A new middleware goes into that order, or its plan says why
10. **Prompts are pure text templates.** `src/server/prompts.ts` builds the three MCP prompts and the `instructions` string with no I/O; the factory lists a prompt only when every tool it directs is enabled. A prompt never calls a tool or an upstream, so it runs outside the tool budget, and its wording never says a tool checks, monitors or guarantees alerts (a test locks that)

## Key Features (21 MCP Tools)

Every location-based tool accepts coordinates, a saved `location_name`, or a free-text `city_name`
(see [Saved Locations](#saved-locations)). Every tool is reachable through both entries, stdio and
`weather-mcp-http`, with the same `ENABLED_TOOLS` set and the same weather output; a remote caller's error
text and saved-location output carry no host path.

**Before you change a tool, read its section in `docs/TOOL_CONTRACTS.md`**:
`sed -n '/^## get_alerts/,/^## /p' docs/TOOL_CONTRACTS.md` (with the tool's name; the four
saved-location tools share `## Saved-location tools`). It holds the tool's sources,
limits, waits, failure rules and what its answer must never say. A changed limit or rule is changed there in the
same commit. Parameters and output are in `docs/TOOLS.md`. The list below only says what each tool is.

1. **get_forecast** - 7-day forecast (NOAA, Open-Meteo, MET Norway as fallback), hourly, minutely and seasonal views, model agreement, alert banner
2. **get_current_conditions** - Current weather: NOAA stations (US), Open-Meteo model, METAR; measured station sections by country
3. **get_alerts** - Official warnings, routed by country: NWS, ECCC, MeteoAlarm, MET Norway, national CAP feeds, JMA, MET Malaysia, keyed Google fallback; avalanche, landslide and flood sections
4. **get_historical_weather** - Past weather from 1940 (Open-Meteo archive, NOAA for recent US dates); measured daily station sections by country
5. **get_weather_summary** - One call for current conditions, forecast and alerts; asks for failed alerts again and never mixes two answers but for two stated exceptions
6. **check_service_status** - Reachability of NOAA and Open-Meteo, cache metrics
7. **search_location** - Geocoding (Nominatim/OSM)
8. **get_air_quality** - AQI, pollutants, pollen; Canadian AQHI, Singapore PSI and US smoke sections
9. **get_marine_conditions** - Waves, swell, currents; rip current risk, observed tides and buoys, modelled tide windows
10. **get_weather_imagery** - Radar (RainViewer) and satellite images (NASA GIBS), as links or one finished map
11. **get_lightning_activity** - Live strikes (Blitzortung.org); a silent feed is never SAFE
12. **get_river_conditions** - River levels and flow: NWPS (US), Environment Agency (Great Britain), ECCC (Canada), GloFAS model elsewhere; measured gauge sections by country
13. **get_wildfire_info** - NIFC incidents (US), NASA FIRMS detections elsewhere; EFFIS fire danger
14. **save_location** / 15. **list_saved_locations** / 16. **get_saved_location** / 17. **remove_saved_location** - Saved-location management
18. **get_aviation_weather** - TAF, METAR, SIGMETs, G-AIRMETs and PIREPs for an ICAO `station` or a location
19. **get_space_weather** - NOAA SWPC Kp, scales, watches and warnings, aurora probability
20. **get_agricultural_weather** - Growing degree days, ET0, soil temperature and moisture for 7 days
21. **get_climate_trend** - ERA5 trend per decade in annual temperature and precipitation

Tools 18 to 21 are in the `full` and `all` presets only, and `get_weather_summary` does not reach them.

## Development Guidelines

### Code Style

- **TypeScript Strict Mode:** All strict flags enabled (see `tsconfig.json`)
- **No `any` types:** Use proper typing or `unknown` with validation
- **Explicit returns:** All functions must return on all code paths
- **No unused variables:** Compiler enforces `noUnusedLocals` and `noUnusedParameters`

### Adding a feature, a tool or an upstream

1. **Verify the live response shape** before writing the parser; record what you saw in the plan doc.
2. **Types first:** interfaces in `src/types/<upstream>.ts`, every field of a third-party response optional.
3. **Validation:** validators in `src/utils/validation.ts`.
4. **Service:** a method on an existing service or a new class in `src/services/`. Decide [garnish or contract](#garnish-vs-contract) first: that decides retries, error class and failure rendering. Cache with a `CacheConfig.ttl` entry.
5. **Handler:** create or extend one in `src/handlers/`, following the existing patterns.
6. **Register a new tool** in `src/server/weatherServer.ts` (`TOOL_DEFINITIONS` and the `CallToolRequestSchema` dispatch) and in `src/config/tools.ts` (`TOOL_NAMES`, presets). `TOOL_NAMES` is the single source; `ToolName` is derived from it. `tests/unit/tool-name-parity.test.ts` reads the dispatch **as text**, so write the arm as `case 'your_tool':` on one line, single-quoted.
7. **Tests:** unit tests with fixture responses, and see [Testing](#testing).
8. **Documentation:** `CHANGELOG.md` `[Unreleased]`, `docs/TOOLS.md`, the tool's section in `docs/TOOL_CONTRACTS.md`, the page of the topic (`docs/FEATURES.md`, `docs/COVERAGE.md`, `docs/DATA_SOURCES.md` or `docs/CONFIGURATION.md`), `README.md` only for a new tool, a main limit or a licence credit (npm shows its first 64 KB, so it stays short), `.devdocs/ROADMAP.md` status row, a `docs/ARCHITECTURE.md` row for each new module; this file only if architecture or a convention changed.
   **Keep `docs/TOOLS.md` short**: parameters with limits and defaults, one example, what each part means, coverage, and every safety statement. How the server chooses, waits, counts and refuses goes in `docs/TOOL_CONTRACTS.md`; detail for one country goes in `docs/COVERAGE.md`. A new country is a table row, not a new block.

### Error Handling

Use the custom error classes of `src/errors/ApiError.ts`, never `throw new Error('Invalid coordinates')` on a tool's own path:

```typescript
throw new InvalidLocationError('NOAA', 'Coordinates outside US coverage');
```

**Security:** All errors are sanitized via `formatErrorForUser()` before returning to users. **Any other site that puts a caught error's text into a tool result reads it through `errorTextForCaller(error)`, never `error.message`**: a remote caller (the HTTP entry) then gets a path-free `remoteMessage` where the error carries one, and one fixed sentence in place of a runtime or library error's text. A local caller gets the message unchanged. An error whose message names a host path gives it a `remoteMessage`. The `get_weather_summary` section line reads an `ApiError`'s `userMessage` (pre-written, no host detail) and passes every other error through `errorTextForCaller`.

A refusal that quotes a value the caller sent on this call throws `CallerInputError` with the value through `quoteCallerValue` (`src/utils/validation.ts`). `formatErrorForUser` then leaves its text alone (no network-code replacement).

`ApiServiceName` is a **closed union**. Newer, peripheral services (FIRMS, Google Pollen, Google Weather, ACIS, NIFC, GeoMet, MeteoAlarm, JMA) deliberately stay outside it and throw plain `Error`s with fixed, pre-written messages; [Garnish vs contract](#garnish-vs-contract) says when that is right.

### Logging

Use `logger` from `src/utils/logger.ts` with structured fields (`logger.info('Cache hit', { key: cacheKey })`).
A security-relevant event carries `securityEvent: true`. All logs go to `stderr` (MCP protocol requirement); **never log to `stdout`**.

**Default logs carry no identifying location text and no coordinate finer than 2 dp, at any `LOG_LEVEL`.** Identifying text is anything the user typed or the geocoder returned about a place: a query, a saved name, an alias, notes, alternate names, a description.

- Coordinates go through `redactCoordinatesForLogging`. Identifying text is logged only behind `isPiiLoggingEnabled()`.
- An error caught on a user-driven path is logged through `describeErrorForLogging` (class and code; message and stack only under `LOG_PII`), never by passing the `Error` to `logger.error`, because its message embeds what the user typed.
- The dispatch catch in `src/server/weatherServer.ts` logs `argKeys` (declared names only) and `extraArgCount`, never `args`; an unknown tool is `unknown`.
- Not logged even under `LOG_PII`: the saved `name` (the geocoder's full address), and the message of `Failed to parse saved locations` (class and path only, because a `JSON.parse` message quotes the file).
- `tests/unit/log-privacy.test.ts` holds the sentinel contract. A new `logger.error(…, error)` site needs an allowlist entry with its reason in `tests/unit/logger-error-channel.test.ts`; an entry that matches no call fails the test.

## Project Conventions (hard-won rules)

These are the cross-cutting rules that recur across releases. Each was learned the hard way; the per-feature reasoning lives in `.devdocs/archive/completed/<feature>-plan.md` (D-numbered decisions) and `CHANGELOG.md`.

### Scope and output stability

- **Automatic enhancement over parameter proliferation.** If new context needs no new upstream input, gate it on conditions rather than adding a parameter.
- **Existing output must stay byte-identical when a new flag/key is absent.** Add new service parameters **optional and trailing**, so `undefined` ⇒ the old path *by construction*. New request variables get a new cache key; no-flag request URLs must not change.
- **Verify byte-identity by diffing built-dist output against the branch base** (md5 of the rendered text for a US point, a non-US point, imperial and metric), and treat the existing fixture tests for that path as the lock — they should pass **unedited**. Live feeds drift, so run before/after spawns back-to-back.
- **A clock time that the server formats follows the 12-hour or 24-hour setting; a time printed as published does not.** US alert times and the end in the alert banner take `timeFormat`. So do Google's alert times, ECCC's marine zone update time and the Swiss, Austrian and Italian avalanche times (`clockText`, which has no default form), and the frame times of the radar. `get_alerts` has no unit parameters, so it uses the server's setting; `get_weather_summary` passes the clock of its call as a trailing argument, never through `args`.
- **One render path per release.** A new computed feature ships on one path (NOAA or Open-Meteo or METAR) and the others get an honest "not available on this source" note.
- **The `source` parameter never cross-falls-back between authorities that answer *different questions*** (gauge vs model, station vs model, incident vs hotspot). An out-of-coverage forced source gets a coverage disclosure, not a fabricated all-clear.

### Garnish vs contract

- **Garnish** (records, normals, composited images, pollen, dryness lines, most automatic sections): one try/catch, degrades silently to "no section" or a one-line note; **no retries**; plain `Error`s. The only garnish failure that *must* surface is a **rejected API key**, for all four keys (CDO refuses `NCEI_API_TOKEN` with HTTP **400**, not 401/403: `NceiTokenRejectedError`). A circuit breaker (`src/utils/circuitBreaker.ts`) is for a garnish product only, one per product and never per host; a contract source never has one, because a request it skips would be a silent gap.
- **Contract** (alerts, model comparison, ensemble spread, river/wildfire routing): failures **propagate** with the service's fixed sanitized message. A fabricated "✅ no alerts" from a failed fetch is a dangerous lie on safety data. Incompatible flag combinations are **validation errors thrown before any request**, never a silent downgrade to a different answer.
- **A positive-assertion-only element may fail silently; nothing that claims coverage may.** The critical-alert banner (`src/utils/criticalAlert.ts` gate and copy, `src/handlers/criticalAlertBanner.ts` the one fetch) omits itself on any failure with a single `securityEvent` warn (or the service's own warn, `src/utils/loggedFailure.ts`) and no retry. That is safe *only* because its absence asserts nothing. The moment a description, schema or doc says these tools "check for alerts", absence becomes an implied all-clear, so none may say it. Keep the failure posture in one module rather than at each render site.
- **A render that replaces the whole answer with an error block carries `isError: true`; a note, caveat or disclosure on an answer does not.** The render returns whether its catch fired, and the handler sets the flag from that. The flag is absent, not `false`, on success. Never infer it at the dispatch by matching text (G45).
- **Distinguish "empty" from "not covered."** HTTP 200 with all-null arrays, HTTP 404 for an uncovered region, and a real empty result mean different things; render them differently (honest-empty with a coverage caveat vs "no coverage here — not an all-clear") and cache the not-covered answer (typed null sentinel) so it isn't re-probed.
- **A runtime dependency may be absent, and the server must still boot.** A dependency reached by a single tool is an `optionalDependencies` entry, loaded through a memoised, single-flight dynamic `import()` at its one call site, never statically. Its absence is a **contract** failure that names the package and the remedy. The exact rules are under `## get_lightning_activity` in `docs/TOOL_CONTRACTS.md`.

### Upstream data hygiene

- **Never trust the HTTP 200 alone.** Open-Meteo and others return 200 with all-null series for uncovered points. Guard with `!= null`, not `!== undefined`: JSON `null` survives `!== undefined` and then coerces to 0 in arithmetic. Declare the types so (`field?: (number | null)[]`). Read one sample through `finiteSampleAt`, and pass a derived value that reaches a render through `finiteOrNull` (both `src/utils/finiteSample.ts`); a `null` takes the module's own "no value" path.
- **An NWS gridpoint marine series of all zeros is a fill value for "not forecast", not a calm sea** (`isAllZero`, `src/utils/gridpointSeries.ts`). A `0` inside a varying series is a reading.
- **A dead feed and a quiet region both answer with zero rows.** FIRMS products are freshness-checked on every call; a stale product is named and excluded, never merged. On the keyless path the clock can lie, so the product's `Global` file decides (`docs/TOOL_CONTRACTS.md`, `## get_wildfire_info`).
- **A product fact lives in the module that uses it, and `src/sources/` references it** by import; it does not repeat the number. A host or a credit that no module exports is written out, and `tests/unit/source-registry.test.ts` compares it with the code. Approval is a review decision and says nothing about whether the upstream works today. The server does not import the registry.
- **Never run a general entity decoder on upstream text.** `decodeDoubledAmpersand` (`src/utils/upstreamText.ts`) undoes exactly one `&amp;`, only in the fields where a doubled one was seen, before `singleLineText`.
- **Parse CSV/JSON by field name, never by position.**
- **A pushed feed is validated before it is buffered.** `parseStrike` (`src/utils/strikeBuffer.ts`) is the only way into the strike buffer; rejects are counted and warned at most once a minute, with no topic or payload text.
- **A quantity whose unit the request does not set is read by the unit in the answer** (`*_units`). With a missing or unknown unit it is not printed. A current's direction is where the water goes, wave and wind directions are where they come from, and a speed of 0 has none (G434, G445).
- **Verify documented shapes live before building on them.** Field names, enum casing, duration formats and error codes have all been wrong upstream. Record the verified shape in the plan doc.
- **No index from the authority is not a low risk.** Say that none is given and that this says nothing about the risk; never fill the gap from season, region or humidity.
- **Bands and categories are computed from the rounded display value** via `displayValue` (`src/utils/displayBanding.ts`), which mirrors the render site's `toFixed` rather than `Math.round`, so the number and its category can never disagree.
- **When a station publishes a value, band off the published value** (NOAA `windChill`); when computing, say what basis was used.
- **Heuristic bands are disclosed as project heuristics** (Fosberg categories, model-agreement bands, frostbite times, WBGT), never presented as official ratings; mandatory inline caveats where the model's assumptions bite (WBGT full-sun).
- **A block of label lines may use single line breaks in a handler.** The dispatch passes every finished answer through `separateLines` (`src/utils/answerLines.ts`, G233). A test that compares dispatched text with a handler's text must apply it too.

### Keys, secrets, attribution

- **Key-in-URL services** (FIRMS, Google Pollen, Google Weather): never log or throw URLs or raw axios errors; every thrown error is a fixed pre-written string; logs carry only `{ status, code }`; unit tests assert the key appears in no thrown message and no logger argument.
- **The MQTT broker URL** (`BLITZORTUNG_MQTT_URL`) can carry credentials. Never log it raw; `redactUrlForLogging` (`src/utils/logger.ts`) is the accessor, and it has no `LOG_PII` opt-in.
- `LOG_LEVEL` is verbosity; `LOG_PII` is identifiability (see [Logging](#logging)); neither lifts the broker-URL redaction.
- **Env vars are permanent and per-feature** — a new Google-backed feature gets its own var (key restrictions make a shared var break silently).
- **A general-purpose boolean env var reads through `parseEnvBoolean`** (`src/utils/envBoolean.ts`). The caller owns its warning channel and its default, so an unrecognized value warns and never silently means "on". Fail-closed privacy flags (`LOG_PII`, `ANALYTICS_ENABLED`) compare `=== 'true'` on purpose and do not move onto it without a separate decision.
- **Standing key policy:** no tool ever *requires* a key; a keyed feature needs a usable free tier; say plainly when a "free tier" still needs a billing account.
- **Attribution strings that a licence mandates are exact** (`Source: Includes weather data from Google`, `Source: Includes pollen data from Google`) — do not reword. Licensed alert text renders verbatim with issue times as published; the exceptions are a feed with `utcStampedAs` (Argentina, all times) or `sentUtcStampedAs` (Brazil, the issue time only), where each document proves the fault before its times are corrected and the answer says so.
- **Upstream text never renders as Markdown block structure.** Prose and raw reports (TAF, METAR, SIGMET, PIREP) go in `fenceRawText`: a fence of `max(3, longest backtick run + 1)` backticks, nothing escaped or trimmed inside (G116). A single-line field goes through `singleLineText` (both `src/utils/upstreamText.ts`).
- Persist nothing from Google APIs beyond the in-memory cache (ToS).
- **Vendored third-party code lives in `src/vendor/`**, carries its upstream licence and provenance (package, version, upstream commit) in the file header, and is proven equivalent by a differential test against the upstream package, which stays a devDependency for that test alone. The small zero-dependency leaf packages (`tz-lookup`, `astronomy-engine`) are pinned **exactly** in `package.json`: the lockfile does not ship.

### Requests and concurrency

The full rules, with the reasons and the tests that hold them, are in `docs/REQUESTS_AND_CACHING.md`. **Read it before you add a
client or change a timeout, a retry or a cache entry.** The cache rules are under [Caching Strategy](#caching-strategy).

- Dedupe concurrent same-key pulls **only** through `sharedPull` (`src/utils/sharedPull.ts`), so a rejected pull is never cached nor left behind.
- A per-upstream rate budget is one `RequestSpacer` per upstream, built in the composition root and passed to every client of that upstream. It reserves
  each start slot synchronously before any `await` (G20) and spaces starts, not completions.
- Every `axios.create`, and the config constant of every direct `axios.get`-style call, passes `adapter: withRequestDeadline()`
  (`src/utils/httpDeadline.ts`) and sets `maxRedirects: 0` and a measured `maxContentLength` named `<SERVICE>_MAX_RESPONSE_BYTES`
  (≥ 8× the largest answer measured). Every mapper turns an oversize and a 3xx into fixed, non-retried text. Wiring tests fail on a site without them.
- The seam repeats a GET once when the server had closed the reused connection. A client or feed that is rationed, or has a spacer, sets `repeatOnReset: false`.
- All requests of one tool call settle within one budget, `max(API_TIMEOUT_MS, 55 s)` from dispatch (`src/utils/toolBudget.ts`). Retry backoffs and
  spacer waits read it too, and a shared pull runs on a fresh budget of its own while each caller waits no longer than its own remainder.
- TLS is never relaxed: a host with a wrong intermediate certificate is listed in `src/utils/missingIntermediate.ts` (one public certificate, one exact
  host, no added trust, never `ca`).

### Process

- **Read real output, not just passing tests.** Several shipped-quality bugs were found only by reading rendered text (a percentage contradicting the words it labelled; a quantity mislabelled in a safety line; `**X** (X)` suffix duplication). Run the built dist against live points before tagging.
- Design → plan → run: `/design-plan` drafts `.devdocs/backlog/plan-<name>.md`; promoting it to the `.devdocs/` root (SETTLED) makes it valid input to `/impl-plan` → `/plan-review` → `/run-plan`, whose last step moves the whole plan set to `.devdocs/archive/completed/`. Update `.devdocs/ROADMAP.md` whenever an idea changes state.
- `scripts/update-docs-for-release.sh` rewrites this file's version, tool count, test count, `Last Updated`, and prepends one "New in" line (pruned to the newest three; it refuses to run if no "New in" anchor line exists) — keep those anchors; **do not add per-release narrative here** (it belongs in `CHANGELOG.md` and the plan doc). It also maintains the link-reference block of `CHANGELOG.md`.
- **Keep this file short.** It is loaded into every session. A limit, a wait or a rule of one tool goes in `docs/TOOL_CONTRACTS.md`, a module's detail in its `docs/ARCHITECTURE.md` row, a request or cache rule in `docs/REQUESTS_AND_CACHING.md`. Only what a person needs before *any* change stands here.

## Testing

```
tests/
├── unit/          # No network: a unit test that opens a socket fails with EUNITNET. May write temp files
├── integration/   # Offline, loopback only: any other connect fails with ENONLOOPBACK
└── live/          # Real upstreams. Never in `npm test`, CI or publish; by hand; some can flake
```

```bash
npm test                                  # Offline gate: unit + integration (what CI and publish run), about 20 s
npm run test:live                         # tests/live/ only, by hand (once per /release); with no file named it runs them all
                                          # LIVE_SKIP_RATIONED=true leaves out SMN Argentina and the lightning broker
npm run test:coverage                     # With the per-file coverage floors
npx vitest run tests/unit/cache.test.ts   # One file
npx vitest run --project unit             # Unit tests only
npx vitest run --project live tests/live/usdm.test.ts   # One live file; refuses to start without a path
```

- **Framework:** Vitest. Follow the existing patterns in `tests/unit/`: arrange, act, assert; nulls, empty values and boundaries.
- Named by subject (`<feature>-handler.test.ts`, `<util>.test.ts`, `<feature>-routing.test.ts`).
- **The existing test file for a path that must not change is the lock.** It should pass unedited; if you have to edit it, the path changed.
- A test that opens a loopback server goes in `tests/integration/`. That guard is in-process: a child that a test spawns is not covered, so give it loopback-only targets. A test that must reach a real upstream belongs in `tests/live/`.
- **No flakiness:** unit tests are deterministic (pin percentile methods, clustering order, time zones). Both projects load `tests/setup/locale.ts`, so they give one result whatever the computer's language.
- **Coverage floors:** the files listed in `vitest.config.ts` `coverage.thresholds` each keep their measured coverage, rounded down. `npm run test:coverage` enforces them on the Node 22 CI leg. A rise is not required.
- The documented test count is every declared test, `live` included, collected without running any (`scripts/lib/collect-test-count.sh`).

## Security Considerations

- **Validate all user input** with the functions of `src/utils/validation.ts` (`validateLatitude`, `validateLongitude`, …) before anything else.
- **Log security-relevant events** (a refused request, a trimmed array, a rate limit) with `securityEvent: true`.
- **Bound every upstream array** before you process it: warn with `securityEvent`, cut it, and say so in the answer (5,000 FIRMS rows, 64 ensemble members, gridpoint series lengths).
- **No hardcoded secrets.** Optional keys come only from environment variables. Never commit a `.env` file.

## Configuration

Every variable is in `.env.example`; those a user normally sets are in `docs/CONFIGURATION.md` with their defaults and limits, and those of the HTTP entry (`WEATHER_HTTP_*`, `WEATHER_OAUTH_*`; the stdio entry ignores them) in `docs/REMOTE_HOSTING.md`. A changed or new variable is changed in each of them that has it.

| Variables | Read in |
|-----------|---------|
| `ENABLED_TOOLS` (default preset `basic`) | `src/config/tools.ts` |
| `WEATHER_DEFAULT_LOCATION` | `src/config/defaultLocation.ts` |
| `CACHE_ENABLED`, `CACHE_MAX_SIZE`, `WEATHER_ARCHIVE_DISK_CACHE`, `API_TIMEOUT_MS` | `src/config/cache.ts` |
| `WEATHER_UNITS` and the overrides for each unit | `src/config/units.ts`; per call `src/utils/unitPreferences.ts`, formatted by `src/utils/unitFormat.ts` |
| `NCEI_API_TOKEN`, `FIRMS_MAP_KEY`, `GOOGLE_POLLEN_API_KEY`, `GOOGLE_WEATHER_API_KEY` | `src/config/api.ts` |
| `LOG_LEVEL`, `LOG_PII` (`isPiiLoggingEnabled`, the one read site) | `src/utils/logger.ts` |
| `WEATHER_HTTP_*`, `WEATHER_OAUTH_*` | `src/config/http.ts` |
| `WEATHER_LIGHTNING_PREWARM` | `src/index.ts`, `src/http.ts` |
| `BLITZORTUNG_MQTT_URL` (never logged raw) | `src/services/blitzortung.ts` |
| `ANALYTICS_*` | `src/analytics/config.ts` |
| `DOTENV_CONFIG_PATH` | `src/config/envFile.ts` |

An unrecognized cache, API, log-level or unit value warns on stderr and falls back to the default; `LOG_PII` and `ANALYTICS_ENABLED` are on only for exactly `true`; the HTTP entry refuses to start without a valid configuration. All four keys are optional, and every tool works without them. The two Google keys need a Google Cloud billing account and are separate keys.

**The server's configuration comes from its process environment and an explicitly named file, never from the directory it was started in.** An MCP client starts the server inside the open project, so a `./.env` would let that project configure it. `src/config/envFile.ts` is the first import of both entries. It passes every dotenv option explicitly, so no other `DOTENV_*` variable changes its behaviour, and a variable the client set always wins over the file.

## Caching Strategy

TTLs live in `CacheConfig.ttl.*` (`src/config/cache.ts`), with their reasons as comments, never as a number or `Infinity` at the call. Reuse an entry when the volatility matches. The entries
with a condition, the archive disk layer and the shutdown order are in `docs/REQUESTS_AND_CACHING.md`. What must always hold:

- **A failure is never written.** A damaged or cut list is not written either, or is held only for minutes with its fault kept in the entry, so that no answer from it hides the fault or gives a ✅ (ECCC alerts, SLF, MET Malaysia, ECCC's river station list). Other station lists that are short are refused, or held for minutes and not hours, so that a whole one is seen soon. A not-covered answer is cached as a typed null.
- Cache the *table*, not the per-date slice, for anything derived from a bulk pull (normals).
- **A metadata entry never holds a reading** (G7). Age, staleness, choice and "in force" are worked out on each call.
- Alert **lists** are kept 5 minutes (`alerts`), longer only where the source's terms ask for it (MET Norway's list, SLF's bulletin); a warning document that its list identifies by date or link is kept 24 hours (`capDocument`).
- `CACHE_ENABLED=false` reaches every service cache, except the few sources whose terms or rate limit forbid a quick repeat
  (MET Norway, SLF, FOEN, MET Malaysia; the row in `docs/CONFIGURATION.md` lists them).
- **Archive disk layer** (`~/.weather-mcp/archive-cache/`): a disk entry is read only when it validates; an unreadable one is
  never replaced; the store is built only by the two entries, so no test or imported service reaches the real home directory.
- **Shutdown** (`src/server/shutdown.ts`) is one bounded, idempotent run. The stdio entry takes stdin EOF, transport close, SIGTERM
  and SIGINT; the HTTP entry SIGTERM and SIGINT only, never stdin. An unhandled rejection is logged and the process keeps
  running; an uncaught exception takes the same run and exits 1 (`src/server/processGuards.ts`). Housekeeping timers are `unref()`'d.

## Commit Conventions

Follow [Conventional Commits](https://www.conventionalcommits.org/): `feat:` `fix:` `perf:` `refactor:` `test:` `docs:` `chore:` `security:`.

Body: a short description, then `**Changes:**` / `**Benefits:**` bullets when the change warrants it, and `Addresses <issue/plan reference>.` when there is one.
**No `Co-Authored-By` or generated-with trailers.**

## Saved Locations

Users save places under an alias ("home", "cabin") in `~/.weather-mcp/locations.json`. `LocationStore` holds the file,
`savedLocationsHandler` the four tools, and `resolveLocationAsync` (`src/utils/locationResolver.ts`) turns `location_name`, `city_name` or
coordinates into a point for every location-based tool. **The rules of the store and the size limits are in the section `## Saved-location tools`
of `docs/TOOL_CONTRACTS.md`; read it before you touch the store, the handler or the resolver.** What must always hold:

- **The store never overwrites a file it could not parse.** Only `ENOENT` means an empty store; every other failure throws from every read and write.
- **No cache**: `load()` reads the file on every operation, so a save in one client is visible to the others.
- **Atomic replace**: temp file, `fsync`, `rename`. A failed save leaves the previous file intact.
- **Keep the store synchronous** (G20): there is no lockfile, so no `await` stands between a caller's read and its `set`.
- **Own keys only**: look an alias up by own key, and never rebuild the object with spread.
- **A broken stored entry is named, never dropped and never treated as absent on a read.** `isSavedLocationEntry`
  (`src/utils/savedLocationShape.ts`) is the one definition.
- New code that reads a file in `~/.weather-mcp/` uses `readRegularFileSync` (`src/utils/regularFile.ts`).

### Location arguments in a tool

A new location-based tool resolves once at the top of its handler, spreads `LOCATION_SCHEMA_PROPERTIES` into its `inputSchema.properties`
in `src/server/weatherServer.ts`, and leaves `required: []`:

```typescript
const resolved = await resolveLocationAsync(args as YourToolArgs, locationStore, geocodingService);
const { latitude, longitude } = resolved;
```

`YourToolArgs` has the optional `latitude`, `longitude`, `location_name` and `city_name`. `get_aviation_weather` takes an ICAO `station` instead, never both.
Name-based lookups echo the place in a `**Location:**` header (`formatLocationLine` / `prependLocationLine`). A named place with no readable name shows its
coordinates; only plain coordinates give no line. `get_forecast` and `get_current_conditions` put the same line under a banner that an error carries.
`ResolvedLocation` carries `country_code` when known, which country-routed tools use to skip the reverse-geocode lookup.

## Running It

`npm run dev` loads the repo `.env` through `scripts/dev-entry.mjs`, which names it in `DOTENV_CONFIG_PATH` unless one is already set; a spawned `dist/` does not. `LOG_LEVEL=0 npm run dev` gives debug logs.
MCP clients spawn `dist/index.js` at session start: a rebuild alone is invisible to an already-running client, so restart the session.

## Code Quality Standards

### Must Pass Before Commit

```bash
npm run build          # TypeScript compilation (0 errors)
npm run lint           # ESLint (0 problems)
npm run typecheck      # tsc over src/, scripts/ and tests/ via tsconfig.eslint.json (0 errors)
npm test              # All tests passing (100%)
npm audit             # Broad pre-commit check: all deps, moderate
```

The publish path has a stricter, narrower gate with no bypass: `npm audit --omit=dev --audit-level=high`. CI runs on Node 22, 24 and 26 (`engines` is `>=22.7.0`) and also smokes the packed tarball, the Claude Desktop bundle and the container image. `./scripts/check-doc-versions.sh` also fails on a gap in the `docs/ARCHITECTURE.md` map and on a committed home path.

**Before you change a workflow, read "What the workflows must keep" in `docs/publishing/PUBLISHING.md`.** Above all: an identity token in any `publish.yml` job is a right to publish to npm, so only `attest-image` and `publish-npm` hold one, and actions are pinned by SHA and npm by one exact version in all four workflows.

### Linting

`npm run lint` runs ESLint over `src/`, `tests/` and `scripts/` with the flat config in `eslint.config.js`, which lists its own ignores.

- `no-console` in `src/` is off only in the logger, `src/index.ts`'s fatal record, the three config parsers and the `.env` loader, which run before the logger exists; never a blanket `allow`.
- `import-x/no-cycle`, `no-floating-promises` and `no-misused-promises` are errors. The typed rules read types through `tsconfig.eslint.json`: a linted file it omits is a parse error, so a new test directory must be added to its `include`.
- `no-explicit-any` applies to `tests/` too: a cast to reach a private member goes through a local structural type (`as unknown as { member: … }`).
- A new `eslint-disable` needs a `-- reason`; unused ones fail the run.

**The two TypeScript entries in `package.json` are deliberate.** `@typescript/native` is TypeScript 7, the `tsc` that `npm run build` runs. `typescript` is `npm:@typescript/typescript6`, the TS 6 API, which typescript-eslint needs because TS 7 ships no JS API. Dependabot ignores `typescript` majors. Collapse the pair when typescript-eslint supports TS 7 (typescript-eslint#10940).

### Before review

Input validated on every user-facing function; the right error class; security events logged; tests for the new behaviour, with the lock tests unedited; documentation updated; no hardcoded values (use `src/config/`); **rendered output read against live points, not just tests**.

## Project Status

- **Version:** 1.153.0 — Production Ready ✅
- **Test Coverage:** 44,361 tests, 100% pass rate
- **Security Rating:** A- (Excellent, 93/100) · **Code Quality:** A+ (Excellent, 97.5/100)

Recent releases (one line each; `scripts/update-docs-for-release.sh` prepends the new line and prunes the list to the newest three — detail lives in `CHANGELOG.md` and the plan docs under `.devdocs/archive/completed/`):

- **New in v1.153.0:** No false all-clear for four more countries, complete hourly forecasts, and warnings say when they start and end
- **New in v1.152.4:** Rivers in Canada and near the US border, an airport's own report, and missing hours are named
- **New in v1.152.3:** Every warning of a storm day in Europe is read, and clearer forecast, river, aviation and aurora lines

## Useful References

- **Specs:** [MCP](https://spec.modelcontextprotocol.io/), [NOAA API](https://www.weather.gov/documentation/services-web-api), [Open-Meteo](https://open-meteo.com/en/docs)
- **For contributors:** `docs/TOOL_CONTRACTS.md`, `docs/ARCHITECTURE.md`, `docs/REQUESTS_AND_CACHING.md`, `docs/publishing/PUBLISHING.md`
- **For users:** `README.md`, `docs/TOOLS.md` (parameters), `docs/FEATURES.md`, `docs/COVERAGE.md`, `docs/DATA_SOURCES.md`, `docs/CONFIGURATION.md`
- `CHANGELOG.md` - the single source for what shipped when
- `.devdocs/ROADMAP.md` - the single source of truth for the status of an idea (idea/planned/shipped/rejected)
- `.devdocs/archive/completed/` - shipped plans: the *why* behind each feature (D-numbered decisions, live-verification notes); `.devdocs/reports/` - reviews, audits, coverage
- Issues and questions: https://github.com/weather-mcp/weather-mcp/issues and GitHub Discussions; vulnerabilities: `SECURITY.md`

---

**Last Updated:** 2027-01-01 (v1.153.0)

This document should be updated whenever major architectural changes are made or new patterns are introduced — not for every release.

<!-- devwf:begin -->
## dev-workflow (installed)

This project runs the **dev-workflow** pipeline. `.claude/commands/` and
`.claude/scripts/` are symlinks into a shared checkout, so the slash commands
and the chaining scripts are the same in every project that uses it. The docs
root is **`.devdocs/`** — design plans, implementation plans, reviews, triage
briefs, the playbook (`orchestration-playbook.md`), the project's bindings
(`orchestration-bindings.md`), and a `README.md` that is the folder map.
**Read `.devdocs/README.md` before touching the pipeline**; the playbook is
the methodology and the bindings resolve every project-specific fact it names.

**The stages, in order.** `/design-plan` (a DRAFT in `.devdocs/backlog/`) →
the human promotes it to `.devdocs/` (SETTLED) →
`.claude/scripts/plan-pipeline.sh <plan>` (unattended: `/impl-plan` → reviews
across vendors → `/plan-triage`) → `/run-plan` (interactive, in a session; it
needs the Agent tool) → `.claude/scripts/post-run-pipeline.sh` (unattended
diff reviews + diff triage) → `/test-drive` → `/release`. Beside the chain:
`/quick-fix` for a change whose *risk* is trivial, `/quota-route` for
deciding where a piece of work should run and whether it should run now,
`/import-docs` to sort documents that were never work out of the queue, and
occasionally `/converge` to find the item that makes the others cheap.
`/batch [N | ITEM…]` runs backlog items one at a time in one session, each to
the point the bindings' `<batch-release>` stops it; `/batch --dry-run` is the
boundary check alone. A person pauses every batch worker on the machine with
`.claude/scripts/batch-hold.sh set --until WHEN --reason TEXT`
and lifts it with `batch-hold.sh clear`. The lead may also set one, only
through its guarded form, capped, and it lifts only its own. A worker reads the
hold and never writes it. `/lead` is an optional session that supervises the
batch workers from disk; `.claude/scripts/lead-watch.sh` is its read-only watch.

**Before launching any script** (`plan-pipeline.sh`, `plan-review-multi.sh`,
`post-run-pipeline.sh`):

- Run `/quota-route <the exact invocation>`, or by hand
  `.claude/scripts/plan-budget.sh <plan>`. It reads the live quota of every
  vendor CLI and prints the exact calls per vendor with a verdict. **Every
  percentage those print is used, not remaining.** Never hand-write a vendor
  quota table.
- Review breadth follows the plan's `Weight:` — one routed reviewer for
  `light` and `standard`, every vendor only for `heavy`. Omit `--agents` and
  the scripts apply that rule; `--all` on a standard plan is a choice, and the
  script says so.
- Scripts with interactive pickers need a TTY: run them with the `!` prefix,
  or pass the plan path and flags explicitly. Exit code **3** means the chain
  suspended itself on quota; its closing block carries the exact `--resume`
  command and the time to run it.
- **A session launching one of the pipeline scripts launches it with
  `run_in_background`, then waits once.** Launch the script with
  `run_in_background`. Then run `.claude/scripts/plan-status.sh --wait` in
  the background and do nothing else for this run until it returns. Check on
  progress only with `.claude/scripts/plan-status.sh` — never `ps`, `pgrep`, a
  hand-written Monitor, or an `until` loop; the same script path runs for every
  project on this machine. When `--wait` returns the run is over, and it exits
  with the run's own code: stop any monitor or shell you started for it before
  reading the results.

**A commit may be checked before it runs.** Where `install.sh` wrote its hook
into `.claude/settings.json`, a session's `git commit` — and `merge`,
`cherry-pick`, `revert`, `am` or `rebase` — first runs
`.claude/scripts/commit-preflight.sh`. It checks the author and committer
identity against the bindings' `<commit-identity>`, and before a plain commit
in this repository it runs the bindings' `<commit-checks>`. A denied commit's
reason names what failed: fix that, then commit. Do not retry it unchanged.

**Every stage ends with a `NEXT` block** — `PROCEED`, `FIX FIRST`, or `STOP`,
then the exact next action. Follow the verb. A `FIX FIRST` that arrives after
`/plan-triage` is that stage's own verdict (amend the plan, then `/run-plan`),
not a sign that triage was skipped.
<!-- devwf:end -->
