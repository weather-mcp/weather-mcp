# GOTCHAS

Curated institutional memory: trigger-keyed traps that have actually bitten
this codebase, each with the rule, why it exists, and the evidence. Entries
carry stable `G<n>` ids and are never renumbered — a retired entry moves to the
Graveyard with a reason rather than being deleted.

This file is **committed**. `/impl-plan` cites matching entries per task,
`/plan-review` checks coverage of them, and `/run-plan` pastes only the matching
entries into a subagent's prompt. Subagents never write here; they report
surprises and the orchestrator curates.

The broader standing conventions live in `CLAUDE.md` ("Project Conventions").
This file is for the sharper, more surprising traps — the ones where the
obvious-looking code is wrong.

---

## G1 — A green `npm test` does not mean the build compiles

**Trigger:** any change to `.ts` source, especially editing a long string
literal in `src/index.ts`.

**Rule:** run `npm run build` and read its output. Never infer build health
from a passing test suite, and never commit on `npm test` alone. The mirror case,
a green `npm run build` over a test file that does not typecheck, is
`npm run typecheck`'s job ([G103]).

**Why:** Vitest transpiles each module itself and does not type-check, so
`tsc` errors do not fail the suite. A syntax error in a tool description can
sit behind 2,492 passing tests.

**Verify:** introduce a deliberate `tsc` error, run `npm test`, and confirm it
still passes.

**Evidence:** 2026-08-23 (`e612a74`, national CAP alerts T10) — an apostrophe
in `the alert's own polygon` terminated a single-quoted string in
`src/index.ts`; `npm test` reported 101 files / 2,492 tests passing while
`npm run build` emitted three TS1005/TS1128 errors.

**Status:** active. **Verify line re-run 2026-09-02** (noaa-forecast-horizon-disclosure curation): typing `deliveredHours` as `string` in `src/handlers/forecastHandler.ts` — the file this plan changed — produced `TS2322`, `TS2365` and `TS2362` (the latter two at the two sites that consume it, which is the load-bearing direction) while `npm test` reported 121 files / 2,941 tests passing; the trap is intact. **Verify line re-run 2026-09-01, second time** (openmeteo-nullable-scalar-types curation): a `TS2322` planted in `src/utils/finiteSample.ts` (1 error) while `npm test` reported 120 files / 2,933 tests passing; the trap is intact. The same run leaned on the load-bearing direction as its keystone: widening 63 scalar declarations *after* the guards had landed produced **0** build errors, which is the only evidence that the four handlers were the complete consumer set (`824dc02`). **Verify line re-run 2026-09-01** (marine-sea-state-taxonomy curation): a `TS2322` planted in `src/utils/marine.ts` (2 errors) while `npm test` reported 118 files / 2,917 tests passing; the trap is intact. The same run met the load-bearing direction on its first task — see [G63]. **Re-run 2026-08-28** (issue-83 absent-strike-distance curation): a `TS2322` and two `TS6133` errors planted in `src/handlers/lightningHandler.ts` — the file this plan changed — while `npm test` reported 114 files / 2,772 tests passing. The trap is intact. The same run also exercised this entry in the **load-bearing direction**: widening `LightningStatistics` to `number | null` *first* produced exactly two `TS18047` errors at the two render sites and no others, which is the only evidence that no other `src/` file consumes the field — a green suite says nothing about it. **Re-verified 2026-08-24** (optional-mqtt curation): two
deliberate `TS2322`/`TS6133` errors in `src/utils/version.ts` still left
`npm test` reporting 103 files / 2,519 tests passing. **Re-verified 2026-08-26**
(cap-disclosure-accuracy curation): the same two error codes in
`src/handlers/alertsHandler.ts` while that file's own suite reported 41/41
passing. The trap is intact and unchanged. Lint candidate — the gate already
runs `build` before `test`; the trap is reading only the second result.

---

## G2 — Long tool descriptions in `src/server/weatherServer.ts` are single-quoted

**Trigger:** editing any `description:` string in `TOOL_DEFINITIONS`.

**Rule:** these are single-quoted TypeScript strings on one very long line.
Never introduce a raw `'` — rewrite the phrase (`the alert polygon`, not
`the alert's own polygon`) rather than escaping, so the line stays readable.

**Why:** the strings are long enough that an apostrophe is invisible in review,
and the resulting error points at a *different* line hundreds of lines away
(the next string literal that gets mis-paired).

**Verify:** `grep -n "description: '" src/server/weatherServer.ts` and confirm
none of the matched strings contains an unescaped `'`.

**Evidence:** 2026-08-23 (`e612a74`) — the reported errors were at
`src/index.ts:783,785,789`, while the actual defect was at `:417` — line numbers
in the file as it was then.

**Status:** active; **file moved 2026-09-09** (issue-95) — `TOOL_DEFINITIONS` was
carried byte-for-byte from `src/index.ts` into `src/server/weatherServer.ts`, so
the rule is unchanged and only the path moved. **Verify line re-run 2026-09-18**
(`35fcba8`, search-location-limit-bound T1, which edits the `search_location`
`limit` description): all 74 `description:` strings in the file parse with a
balanced closing quote and none carries an unescaped inner `'`. The replacement
text was chosen apostrophe-free rather than escaped, per the rule. Related: [G1],
and [G103] — the same file's *test* side is typechecked only by `npm run typecheck`, never by the build.

---

## G3 — `XMLValidator.validate` accepts several documents that are not one root

**Trigger:** parsing XML from any upstream feed.

**Rule:** validate with `XMLValidator` **before** parsing (the parser itself is
lenient and will not throw), and then **also** check the parsed shape: exactly
one root key that does not start with `?`, and that key's value must not be an
array.

**Why:** three separate gaps, all verified live against `fast-xml-parser`
5.11.0. `XMLParser.parse('<a><b></a>')` returns `{"a":{"b":""}}` without
throwing, so the parser can never be the well-formedness check. `XMLValidator`
*accepts* two distinct self-closing roots (`<rss>…</rss><feed/>`). And it also
accepts two self-closing roots sharing a tag name (`<alert/><alert/>`), which
the parser then silently coalesces into a single key holding a 2-element array
— which is why "exactly one non-PI root key" alone is insufficient. The `?xml`
and `?xml-stylesheet` processing-instruction keys are why the check excludes
`?`-prefixed keys rather than counting all keys.

**Verify:** `src/utils/capParse.ts` `parseXml` guard 7, and the two-root cases
in `tests/unit/cap-parse.test.ts`.

**Evidence:** 2026-08-23 (`f1b757e`, national CAP alerts T3) — found in scratch
against the installed parser version, not from documentation.

**Status:** active.

---

## G4 — A right-root document with no usable envelope is not an empty feed

**Trigger:** parsing any index/list response on safety-critical data — alert feeds, and the wildfire
feeds too: a FIRMS CSV (its envelope is the header line) and NIFC's ArcGIS FeatureServer JSON.

**Rule:** distinguish three outcomes explicitly — a valid envelope with no
items (**honest empty**, return normally), a missing or unusable envelope
(**throw**), and a transport failure (**throw**). Never return `[]` for a shape
you did not recognise.

**Why:** `<rss><error>maintenance</error></rss>` and `<rss><channel/></rss>`
both have the expected root. Returning `[]` for them renders a ✅ "no active
alerts" built from a maintenance page — a fabricated all-clear, which on alert
data is the single worst failure this codebase can produce. Note
`<rss><channel/></rss>` parses `channel` as the empty **string**, not an
object, so the check must be `isPlainObject`, not truthiness.

**Verify:** `parseCapIndex`'s envelope checks and the corresponding cases in
`tests/unit/cap-parse.test.ts` / `tests/unit/national-cap-service.test.ts` (the lifecycle-emptied case: `tests/unit/national-cap-unquiet-envelope.test.ts`, `tests/unit/alerts-national-cap-unquiet-envelope.test.ts`); for the
JSON feeds, the `wrong-shaped 200 body` blocks in `tests/unit/meteoalarm.test.ts` /
`tests/unit/geomet.test.ts` and `tests/integration/alert-feed-body-shape.test.ts`; for Google
Weather, the `wrong-shaped 200 body` block in `tests/unit/google-weather-service.test.ts` and
`tests/unit/google-alerts-envelope-dispatch.test.ts`; for the Environment Agency gauges, the
`wrong-shaped 200 body` block in `tests/unit/environment-agency-service.test.ts` and
`tests/unit/river-ea-bad-body-dispatch.test.ts`.

**A list can be sound and one entry not** (2026-12-27): count the entry, show the rest, give no ✅, and do not cache the list. Verify:
`tests/unit/noaa-alerts-damaged-list.test.ts`, `tests/unit/alerts-nws-damaged-entry.test.ts`, `tests/unit/meteoalarm-empty-entries.test.ts`.

**A dropped entry can make a later filter's empty result false.** `[null, a tidal station]` is not an
empty list, but the river-name filter leaves none, and the answer then says that no river gauges exist.
When entries were dropped and the filter that the reader's sentence rests on keeps none, refuse the
body, or carry the dropped count to the render (2026-12-22, `54d160fa`).

**Evidence:** 2026-08-23 (`f1b757e`) — raised as a blocker in the Codex plan
review (codex-R2) before implementation. 2026-11-10, alert-feed-body-shape
(`09e7311`): MeteoAlarm and GeoMet read their list with `?? []`, so an HTML page,
a gateway object or `''` rendered the all-clear and MeteoAlarm cached it for 5 min.
Both now guard the JSON envelope with `isPlainObject` + `Array.isArray` before
`cache.set`. Where the guard also requires `Array.isArray(body.list)`, a truthiness
outer check is an *equivalent* mutant for JSON (G45): no JSON value is truthy, not a
plain object, and carries an array-valued key. Keep `isPlainObject` anyway; it is
what states the contract.

**Third JSON alert service, 2026-11-23** (google-alerts-envelope, `89e96ad`):
`GoogleWeatherService` read `response.data?.weatherAlerts` and treated a missing list as
an empty one, so an HTML page, a gateway object, `''`, `null` or `{}` rendered the
all-clear and was cached for 5 min; a `null` element was a raw `TypeError` in the
handler sort. It now requires a plain object whose `weatherAlerts` is an array of plain
objects. A `regionCode`-only body is **refused** too: two live passes (2026-08-18,
2026-11-23) saw a quiet covered point send `weatherAlerts: []`, never omit it.
**Revisit trigger:** a live 200 from `publicAlerts:lookup` carrying `regionCode` and no
`weatherAlerts`. The check runs outside the request `catch` (a private
`requestPublicAlerts` holds the request), so the refusal is never re-mapped to the
generic failure text. Every JSON alert service now guards its envelope.

**Extended 2026-11-10** (`a5fb0bb`, alert-feed-body-shape diff review codex-C1) —
**check every level the parser skips on, not only the list members.** The first guard
required each `warnings[]` entry to be an object, but `parseFeed` skips an entry whose
`alert.identifier` or `info` is unusable. `{ warnings: [{ alert: "malformed-alert" }] }`,
a `null` alert and an `info` of `''` therefore passed the guard, were skipped as empty,
and rendered the all-clear. A field the parser may skip on is allowed to be **absent**
(that is the verified empty shape). When it is present it must have the verified type,
or the guard throws. Pin one body whose outer element is an object and whose nested
record is a string, through the service and through the dispatch.

**Extended 2026-12-14** (cap-index-unknown-members, `42583c01`, `c495fb11`) — **a usable envelope can still hide
unread members.** A checked CAP index read only its member key (`item` / `entry`), so a quiet channel whose warnings
arrived under another tag (`<entry>` in RSS, an `<items>` wrapper, `<item>` beside `<channel>`) was an honest empty and
rendered ✅. Count every **structured** envelope member outside the RSS 2.0 / Atom 1.0 element names as unread
(`reportUnknownMembers`, `unknown-envelope-member` warn). Exclude by **name**, never by content: four live feeds (SA, TH,
SB, TC) carry a channel `<image>` that holds both a `title` and a `link`, so a "looks like an item" test counts a logo.
Scalar extensions (`dc:publisher`) are not counted: a warning always has child elements.

**Wildfire feeds, 2026-11-25** (wildfire-feed-envelope, `666a97f` FIRMS, `83a9560` NIFC). Both
`get_wildfire_info` authorities read any 200 as an answer. `parseFIRMSCsv` returns `[]` for an empty
body, HTML, or a header without its required columns (every `indexOf` is `-1`, every row skipped), so a
maintenance page rendered "No satellite fire detections". ArcGIS answers a query error **as HTTP 200**
with `{"error":{…}}` and no `features` (measured live 2026-11-25), and the handler's
`response.features || []` rendered "✅ No active wildfires found" — **cached for 30 minutes**, because
the design's claim that `queryFirePerimeters` writes no cache was wrong (impl recon caught it). The CSV
envelope is the header naming `latitude`, `longitude`, `acq_date`, `acq_time` (not `instrument`: the
flat file omits it), plus "at least one data line parses when there are any"; a partial row drop stays
usable. Both guards run outside the request `catch`, in the Google shape. **Verify** also: the `wrong-shaped
200 body` block in `tests/unit/firms-service.test.ts`, `tests/unit/firms-csv-envelope.test.ts`,
`tests/unit/nifc-service.test.ts`, and `tests/unit/wildfire-feed-envelope.test.ts` (through the handler).

**Status:** active. Sharper instance of CLAUDE.md's "never trust the HTTP 200
alone" and "distinguish empty from not-covered".


**Extension, 2026-12-03 (national-cap-brazil, diff review codex B2):** an age window can manufacture the empty
answer too. A windowed index whose items have all aged out returns the same empty list as an index with no items,
so it needs the same envelope check; checking only "member key absent" let a maintenance channel carrying one stale
item render a nationwide all-clear. `parseCheckedMembers` (`src/utils/capParse.ts`) runs `isQuiet` in both places.

On the strict CAP paths (RSS and Atom) and the windowed Atom path an `error` element is refused at any depth of the envelope metadata (not inside members), and a non-element member is counted outside the item cap so it can never displace a real one (2026-12-05, plan-strict-cap-index-members). A non-element is any member with no child field: `<item/>`, text, and an attribute-only or attributed-text member such as `<item xml:lang="en"/>`, which the compact parser turns into a plain object (diff review codex-B1). A windowed RSS feed without `strictIndexShape` runs the same checks, with the any-one-field quiet rule (`title`, `link` or `description` text), as windowed Atom has (2026-12-05, plan-windowed-rss-checked-index).

**Extension, 2026-12-07 (observed-climate-trend, diff review codex B1/B2, `1f756611`):** a row parser that *skips* bad
rows can empty a valid-looking envelope on its own. `parseClimateTrendDaily` checked only that the arrays had equal
lengths, skipped every invalid date, and then built one row per year, so `{"time":[]}` or a body of unparseable dates
rendered "0 of the 30 needed" as an honest answer and cached it for an hour. Count the rows the parser accepted and
throw when it is 0. The same parser summed finite daily values into a non-finite annual total (`1e308` × 365): a check
on each sample does not cover the aggregate, so check the aggregate's finiteness too before it reaches a fit or a cache.

**Extension, 2026-12-11 (alerts-unearned-all-clear, ROADMAP row 301; `ece3ce95`, `2e46478b`):** the **lifecycle
filter** can empty a list after the parser, so a parse-time envelope check is not enough. A checked index (strict or
windowed) whose channel had no title or no link but listed one *expired* item passed the parse with one entry; the
service read the document, `filterActiveCapWarnings` dropped it, and the handler rendered the nationwide ✅ that the
same envelope with no item was refused. Do not refuse at parse time (a live warning would be hidden because the channel
lost its title). The parse reports instead (`parseCapIndex`'s `reportUnquietEnvelope` → `unquietEnvelope: true`), and
the service refuses only an **empty active view** with nothing unavailable and no trim (`refusesEmptyView`,
`src/services/nationalCap.ts`), in `readView`, so a list cached while one warning was active is refused once that
warning expires inside the TTL. A refused list is not cached. Fixture rule learned from the plan review (codex-R1): the
index window and the CAP document's `expires` are separate inputs — a windowed Atom "bad envelope" must omit all of
`id`, `updated` and `title` (the any-one-field rule), keep the entry `updated` inside the window, and expire the
document on its own, or the row tests the window and not the lifecycle filter.
---

## G5 — `Cache.generateKey` joins with an unescaped `:`

**Trigger:** building a cache key from two or more untrusted upstream strings.

**Rule:** encode the tuple as **one injective token** —
`JSON.stringify([a, b])` — and pass that as a single component. Never pass the
untrusted parts as adjacent components.

**Why:** `Cache.generateKey(...components)` joins with `:` and escapes nothing
(`src/utils/cache.ts:175-189`). Upstream identifiers routinely contain colons
(`urn:uuid:…`), as do ISO timestamps, so `('thread:2026-08-23T00', '00:00Z')`
and `('thread', '2026-08-23T00:00:00Z')` collide — serving one alert's document
under another alert's key.

**Verify:** the key-injectivity test in
`tests/unit/national-cap-service.test.ts`.

**Evidence:** 2026-08-23 (`0918007`, national CAP alerts T4) — raised in the
Codex plan review (codex-R4) with the concrete colliding pair.

**Status:** active. Lint candidate — a rule flagging `generateKey` calls with
more than one non-literal argument.

---

## G6 — Cache the unfiltered set; filter at read time

**Trigger:** caching any list whose members expire, are superseded, or are
otherwise time-filtered.

**Rule:** cache the **complete, unfiltered** parsed list and run the filter on
every return, cached or fresh. Never cache post-filter. Any count derived from
the filtered view must be derived **at return**, never cached alongside the
list.

**Why:** two distinct bugs. Caching post-filter stops an original alert
reappearing when the Update that superseded it expires first (supersession is
deliberately evaluated after expiry, so an expired Update's references are
inert), and it re-fetches every expired document on each refresh. Separately, a
count computed at refresh time and cached will be rendered over a
*re-filtered* list later — so a disclosure line can name a number that
contradicts the block printed beneath it.

**Verify:** `MeteoAlarmService.getWarnings` (`src/services/meteoalarm.ts:285-318`; both returns go through `filterActiveWarnings`, now `filterCapLifecycle`)
and `NationalCapService.readView`; the resurrection and derived-count tests in
`tests/unit/national-cap-service.test.ts`.

**Test a warm read on both sides of a time limit.** When a count or a notice ends at a clock time, a first read before the limit and a cached read after
it do not show that the notice survives a cache hit: the cached read expects it to be gone. Read the cache once more before the limit
(2026-12-19, cap-impossible-expiry diff review).

**A list can also be older than its publisher allows while it sits in our cache** (2026-12-24, meteoalarm-large-feed). MeteoAlarm's short list carries
its own `updated`, and the service refuses one over 3 hours old. The age is tested on every read, not only at the fetch, and the count that depends on
the clock is made at the read too.

**Evidence:** established by MeteoAlarm; re-confirmed 2026-08-23 (`0918007`,
`17b403b`) where the count half was raised as a major plan-review finding (R2)
before implementation.

**Status:** active.

---

## G7 — Never freeze per-refresh state into a long-TTL cache entry

**Trigger:** enriching a cached record with data fetched separately (geometry,
a secondary lookup) after reading it from cache.

**Rule:** cache the record **without** the enrichment state, build a fresh copy
each refresh, and write the enrichment only into the copy. Cache the
enrichment itself only on **success**, so a failure is retried next time.

**Why:** the document cache has a 24-hour TTL; the enrichment can fail
transiently. Writing the failure flag into the cached object makes one timeout
render that alert degraded for a full day, long after the upstream recovered.

**Verify:** `freshCopy` in `src/services/nationalCap.ts`, and the
fail-then-succeed-across-refreshes test in
`tests/unit/national-cap-service.test.ts`.

**Evidence:** 2026-08-23 (`0918007`) — raised as a major plan-review finding
(R1) before implementation.

**Extended 2026-11-10** (`34ec78d`, river-gauge-staleness T1) — **a response
whose body *is* per-refresh state takes the state's TTL, not the identity's.**
The NWPS bounding-box list looks like gauge identity (names, coordinates) but
carries each gauge's live stage, flow and flood category, and it was cached 24 h
— so a river that went into flood kept its green check for a day, while a code
comment beside it described the status as "on a 30-minute cache". Before reusing
a long TTL for a list, check whether any field the render reads is a reading;
if one is, the list is on the reading's clock (`CacheConfig.ttl.nwpsGaugeStatus`).

**A test that pins `CACHE_ENABLED='false'` cannot prove "never cached".** `NominatimService` (and every service
that guards on `CacheConfig.enabled`) skips both the read and the write when the cache is off, so an assertion
that a failed lookup is asked again passes whether or not the failure is cached. Turn the cache on in that file
and build the service fresh per test (2026-12-06, failed-lookup-border-fallback `5674bfac`: the diff review's
mutant M14, caching a rejected lookup, survived until the pin was removed).

**A cached body is validated as deeply as its reader validates it, before the write.** When a service caches a raw
body and a pure classifier reads it later, an envelope check alone at write time caches every body the classifier
will refuse (a null feature, a wrong id, a null nested slot), and the reader then fails on every call for the whole
TTL. Export the classifier's structural half (no clock) and run it before `cache.set`; leave only the age rules at
read time (2026-12-07, eccc-aqhi `ab39347c`, diff-review codex B1: `assertAqhiObservationBody` /
`assertAqhiForecastBody` in `src/utils/ecccAqhi.ts`).

**Also (2026-12-10, `6e0fa39f`):** the depth is every member, and the write check and the reader share one predicate.
Tightening a write check moves what "well-formed" means for existing tests: a lock fixture written to the old envelope rule
(members with no `timestamp`) is now refused, so the lock needs a fixture-value edit, named as F12 in the plan, not a
changed assertion. Grep the lock files' fixtures against the new predicate before claiming "locks pass unedited"
(`isUsableObservationMember`, `src/utils/observationCore.ts`; `noaa-observation-list-envelope.test.ts`).

**Status:** active, extended 2026-11-10, 2026-12-06, 2026-12-07 and 2026-12-10.

---

## G8 — A bounded array that trims must never be used for exclusion

**Trigger:** applying a cap to any upstream array whose members are then tested
for membership/containment.

**Rule:** when a cap trims a set used to decide "does this apply to the user?",
discard the set **entirely** and disclose it. Never keep the partial set.

**Why:** with polygon rings, keeping the first 256 of 257 means a point covered
only by ring 257 reads as *elsewhere* and the warning is dropped — a fabricated
all-clear produced by a defensive limit. Degrading the whole warning to the
disclosed country-level path is the safe direction.

**Verify:** `buildRings` in `src/utils/capParse.ts`, `applyRings` in
`src/services/nationalCap.ts`, and the 257-ring tests in both suites.

**Evidence:** 2026-08-23 (`f1b757e`, `0918007`) — raised as a major plan-review
finding (codex-R5).

**Also (2026-12-10, `7c363d00`):** a *dedupe* loses members the same way a cap does. `normalizeIndexEntries` kept the first of two index entries sharing one identifier and skipped the second uncounted, though the second named a different document; an expired first document then read as an all-clear. A discarded member that carries something the kept one does not (here a different link) is counted in the unavailable count; only a true duplicate (same link) is dropped silently.

**Also (2026-11-29, `610c66f`):** a row cap must not *return early* while the parser still has an envelope to check. `parseStormReportCsv` returned at row 5,001, before its three-section check, so an over-cap body missing a section was accepted as "trimmed" and cached. Flag the overflow, keep scanning the structure, decide at the end.

**Status:** active. Note the companion trap: a pure zero-I/O util *detects* the
trim but cannot log it, so the **service** must emit the `securityEvent`
(found at `17b403b` when the inline path was trimming silently).

---

## G9 — Live smoke tests must rethrow anything that is not a transport failure

**Trigger:** writing or editing a test under `tests/live/` that hits a live
API.

**Rule:** classify the caught error. Skip **only** on the service's own fixed
transport strings, and skip through `skipUnverified(ctx, note)`
(`tests/helpers/liveSkip.ts`), never by logging and returning; **rethrow**
everything else. Put every `expect` **after** the `try/catch`. Declare an empty
upstream explicitly rather than letting an all-items loop pass vacuously.

**Why:** `tests/live/` runs only under `npm run test:live`, once per release, and
a human reads the result. A catch-all that swallows assertion and shape errors
turns a real upstream contract regression into a logged "network flake" that
nobody investigates — and a vacuous loop over an empty feed makes a broken
parser look healthy.

**Verify:** `grep -n 'TransportFailure\|throw' tests/live/national-cap-alerts.test.ts`,
and confirm no `catch` block in that file contains `expect(`. Same for
`tests/live/lightning-broker-smoke.test.ts`, `tests/live/japan-alerts.test.ts`
and `tests/live/international-alerts.test.ts`, and (since 2026-11-30) for
`global-rivers`, `global-fire-weather`, `model-comparison`, `ensemble-spread`, `almanac`,
`metar`, `imagery-composite` and `aviation-weather` under `tests/live/`; `global-wildfire`
has no catch and classifies the handler's rendered `Error details:` line instead. Their
classifiers are `tests/helpers/liveServiceTransport.ts`, locked offline by
`tests/unit/live-service-transport.test.ts`. Since 2026-12-06 the same helper also covers
`cpc-outlook`, `snotel`, `space-weather`, `spc-storm-reports`, `usdm` and `ea-flood-warnings`.

A service's catch-all fixed message must not reuse its transport wording (`unreachable`,
`is not available`) **in a classifier**: the classifiers match exact transport strings, so the
risk is a classifier that lists such a text. `coops`, `nhc` and `ndbc` still share `is not
available` between the catch-all and a non-3xx status; no classifier lists it (2026-12-09).
A test's own direct axios request is classified by `isDirectAxiosTransportFailure`
(`tests/helpers/liveServiceTransport.ts`).

**Evidence:** 2026-08-23 (`2d564ef`) — the shape being avoided is
`tests/integration/international-alerts.test.ts:299-325`, which puts its
`expect`s inside the tolerant catch; raised as a major plan-review finding
(codex-R7). Fixed 2026-11-27 (`1d774d6`): that file is now
`tests/live/international-alerts.test.ts`, and its two live tests skip only on
exact per-service transport strings from `tests/helpers/liveAlertTransport.ts`,
locked offline by `tests/unit/live-alert-transport.test.ts` (`a38fea8`).
Extended 2026-11-30 (live-transport-classifiers, `f793c62`, `973ec8d`, `654ce2b`, `fad2293`,
`d662f0d`): nine more live files migrated to per-service classifiers. The fire-weather test's
Fosberg regex had no `u` flag and could never match, and the tolerant catch had logged that
assertion failure as a network skip since v1.36.1.
**Extended 2026-12-09 (live-suite-verdicts, `8325ec06`..`bf72f131`): a skip is a Vitest skip, and
two traps come with it.** Every live file now ends an unverified run with `skipUnverified`, so the
summary reads `N skipped` with each reason as its note, and `tests/unit/live-verdict-wiring.test.ts`
fails on a "skipped" console line or a bare `ctx.skip(`. (1) `ctx.skip` works by **throwing**: inside
a `try` whose `catch` swallows, the test is reported skipped **and keeps running** (probe, Vitest
5.1.0). Call it from a `catch` block or after the `try/catch`, never inside a `try` body. (2) Under
the live project's `retry: 1`, a skip on attempt 2 **replaces a failed attempt 1** with a skipped
result (`run.*.js`, `{ state: 'skip', … attempts }`), so a real assertion failure followed by a
flake read as a skip. `skipUnverified` reads `ctx.task.result.attempts` and rethrows the earlier
failure (plan-review codex-R1). Also: an inferred `async (ctx) =>` does not narrow after
`ctx.skip(note)`; the helper is a function declaration returning `never`, which does (codex-R3).
Extended 2026-11-30 (firms-status-messages, `300cd52`): **when the handler fans out and renders
only the first rejection, classify every rejection, not the rendered line.** `get_wildfire_info`
throws `failed[0]` of its FIRMS products (`wildfireHandler.ts:657-660`), so widening the classifier
to 429/5xx would have let a skippable first product hide a 403 from the second. The live smoke now
records every product rejection through a call-through spy and rethrows the first non-transport
one before it reads the rendered `Error details:` line. It also pins `mapKey: ''`, because an
exported key silently moves a "keyless" smoke onto the keyed path.
Extended 2026-12-04 (national-cap-document-outcome, `c5cef22`, `1872846`): **a service that
degrades per item instead of throwing needs a typed outcome, and a live file with several result
blocks needs the check in every block.** National CAP counts a failed document rather than throwing,
so an all-unusable refresh returned `warnings: []` and passed as "list is empty right now". The fix
is a typed count (`documentOutcomes`) read by a pure verdict (`tests/helpers/liveCapDocumentOutcome.ts`),
never message text. The plan applied it to one of three `getWarnings` blocks in
`tests/live/national-cap-alerts.test.ts`, and the plan review caught the `id` and `mx` blocks:
`grep -n 'getWarnings' <live file>` and check each block.
The diff review then found two more vacuous passes the first verdict allowed: a definitive 4xx counted
as transport (now `refused`, marked at `toFeedError`, `2e7acec`), and an index whose every entry was
dropped before the document stage. **A definitive refusal and a dropped entry are failures to read,
not transport and not quiet.**
Extended 2026-12-06 (live-transport-classifiers, `3a275efb`, `8e0a310c`, `0882d12b`): five garnish
services' catch-all text had reused `unreachable` or `is not available`, the words their live
classifiers skipped on. Each now says `request failed unexpectedly`, non-3xx HTTP answers say
`returned status <N>`, and six live tests classify through the shared helper.
**Widening a classifier re-opens the fan-out clause** (`8dbfc8aa`, diff-review gemini F-1): adding
429/5xx to CPC's set let a 503 on the first of the service's four layers skip the test and hide a 404
on another, because `pointLayers` threw only the first failed layer. A fan-out test throws
`fanOutFailureToThrow(failures, classifier)` (`tests/helpers/liveServiceTransport.ts`): the first
refused failure, else the first. When you widen a classifier, grep its live file for a fan-out.
**A live guard that tolerates one station's outage must let a typed empty reach the fallback**
(extended 2026-12-07, coops-water-temperature, plan-review codex R4, `9702f6f2`). The service answers
a quiet sensor with a normal `no-data` (or an empty `data` array), not an error, so a first-candidate
`expect(kind).toBe('data')` fails before the next station is tried. Loop the candidates; a typed
empty or a reading the selector refuses advances; transport strings skip; parser errors rethrow;
assert after the loop and name the ids and outcome kinds tried.

**A wrong query and a bad spell can give the same body** (extended 2026-12-24, steady-tests). NOAA's
CPC map server answers HTTP 200 with `error 400 "Failed to execute query."` in both cases. So such an
answer is never transport and never a skip: ask again, count only a good answer, and stay red without
one (`tests/helpers/liveCpcAsk.ts`). And no setup file may import a module that reads a server setting:
it would read the shell's value before `tests/setup/clean-env.ts` clears it.

**Status:** active.

---

## G10 — Byte-identity sweeps: run back-to-back, key both sides, and prove the hash is not vacuous

**Trigger:** proving output is unchanged by diffing built-dist output against a
base worktree.

**Rule:** build both trees first, then run the two probes **back-to-back**.
When a probe needs an API key, load it once and pass it **explicitly into both
child environments**. Assert the keyed marker (e.g. the provider's attribution
line) is present in both outputs *before* comparing hashes. A diff of one line
that is a feed's own timestamp is drift, not a regression — re-run tighter
rather than "fixing" it.

**And the inverse, which is the more dangerous half: an identical md5 proves
nothing until you have confirmed the changed line was actually rendered on both
sides.** Before trusting a match, grep both outputs for the construct under test
and assert it is present. A feed that is failing renders a degraded block with
the construct absent, so both sides hash the same and the sweep reports success
without having exercised the change at all.

**Why:** three independent traps. Live feeds embed their own `Updated` stamps, so
a gap of even a few minutes between runs fabricates a diff. And `.env` is
gitignored, so a base worktree has none — `dotenv` reads each process's own
cwd, meaning the base silently runs *keyless* while the branch runs keyed, and
the resulting mismatch gets blamed on the feature. *(2026-11-27, env-file-explicit-path: no build after v1.35.32 reads a cwd `.env`, so a branch built from then on runs keyless too unless the probe sets `DOTENV_CONFIG_PATH`, or passes the keys, on **both** sides. A pre-change base still reads its cwd `.env`. The rule, key both sides, is unchanged.)* Third: a *matching* hash is a
false negative whenever the upstream is down, and nothing about the result says
so — the sweep's own output looks exactly like a pass.

Note the load asymmetry that makes the third trap easy to hit: `detail="full"`
fetches 25 alert documents where `standard` fetches 10, so the heavier detail
level rate-limits (SACHET 403s) on a path the lighter one sails through. The
sweep at default detail can be green while the at-`full` read is silently empty.

The same load asymmetry on Open-Meteo: an `include_normals` probe on a cold process pulls the
full archive table, and the archive's limit is **hourly**. About 30 such pulls in 15 minutes
(ten base/branch pairs plus re-runs) returned `{"reason":"Hourly API request limit exceeded. …"}`
(HTTP 429) on every later pull, and spacing the probes did not help until the hour turned
(normals-failure-wording T3, 2026-10-30). The construct check catches it. Then stop probing,
confirm with one two-day `archive-api.open-meteo.com/v1/archive` request, and resume after it
answers 200. Do not widen the gap between the two spawns of a pair to dodge the limit. A 75 s gap
drifted an observation-age line (`30 minutes ago` against `31`), which is the first trap again.
The archive also has a **daily** limit, and once it trips nothing helps until about 00:00 UTC:
`{"reason":"Daily API request limit exceeded. Please try again tomorrow."}` (HTTP 429) on every archive
request for the rest of the UTC day, while `api.open-meteo.com` still answers 200 (agriculture-tool,
2026-12-07, from ~11:00 UTC after a day of batch-run QA). The service's `makeRequest` ladder retries it
four times (~5 s) before the caller sees it. Plan an archive-dependent live read for early in the UTC
day, count archive calls across the day's rows, and record an archive-only check as unverified pending
the reset rather than calling it green on a matching 429.

**Verify:** `.claude/scratch/national-cap-alerts/alerts-sweep.mjs` (gitignored
scratch) and the md5 table in the archived plan set's implementation notes.
Before trusting any match, `grep -c` both outputs for the construct under test
and confirm the count is non-zero on **both** sides — an identical hash over two
degraded blocks is the failure this check exists to catch.

**Evidence:** 2026-08-23 (national CAP alerts T9) — the first sweep showed
Kansas City differing; the diff was one line, NOAA's own `**Updated:**` stamp
advancing 1:02 → 1:06 AM. A tighter re-run was byte-identical with no masking.
The key-propagation half was raised as a major plan-review finding (codex-R10).
The drift half recurred verbatim 2026-08-24 (`6c6a749`, remainder-note-detail
T3): Kansas City again differed by exactly the `**Updated:**` stamp, and New
Delhi by two alert blocks transposing as the feed churned.

2026-08-24 (`6c6a749`) added the vacuous-identity half: the at-`full` India read
returned md5-identical base vs branch and would have been recorded as a pass, but
SACHET was 403-ing — the output carried `99 alerts … could not be loaded` and no
remainder line at all, so the one line the change touches was absent from both
sides. Six back-to-back retries all failed; a 4-minute backoff got a healthy pair
on the second round, and the real diff was then exactly one line.

**Extended 2026-08-27** (`028b750`, river/marine band-rounding T5) — **the
vacuity can come from the *subject you picked*, not only from a failing feed,
and that half survives a perfectly healthy upstream.** The plan named St. Louis
as the US river point for a change to the forecast-series flood label. Roughly
4 in 5 NWPS gauges carry no forecast series at all, and St. Louis's carry none —
so even on a green feed that probe renders no series, exercises none of the
changed code, and hashes identical on both sides. The run's first sweep hit
*both* halves at once: the construct count was zero because NOAA was also
rate-limiting, and the body read `Error details: Rate limit exceeded for NOAA`
on each side. **So the construct grep is not only a health check on the feed; it
is a check that the subject you chose can express the construct at all.** Choose
the probe subject by confirming it carries the construct (here: probe candidate
tidal and major-river points and keep one whose gauges have a series — Portland
OR yielded 8), then assert the count, then compare hashes. Re-pointing there took
the count from 0/0 to 16/16.

**The base column can be the defect's own proof, 2026-09-02** (`d40e309`,
noaa-forecast-horizon-disclosure T3). Where the defect *is* "the output does not
distinguish X from Y", the sweep's **base** hashes state it in one line: Memphis
at `days: 7`, `days: 10` and `days: 16` all hashed to `11bb816c…` on base, and
the two summary probes at `days: 7` and `days: 10` both to `8c88efa8…`. Two
probes that *should* differ hashing identically is the bug, not drift — the
opposite reading from this entry's usual one, and worth asserting deliberately
when the plan's whole premise is that a distinction is missing.

**The unit-level twin, 2026-09-03** (`84fbcef`, critical-alert-banner T4). This entry is
written for live sweeps, but the vacuity is available to **any `toBe` between two generated
strings**, with no network involved. A byte-identity contract of the shape "render with the flag
absent equals render with the flag `false`" passes just as happily when a fake service failed and
both sides are an error string — and a unit test has no feed to blame, so nothing looks wrong.
Five such locks came back from the subagent comparing two renders with no assertion that either
had rendered; the fix is the same construct check the live half uses, one line per side
(`expect(textOf(a)).toContain('# Weather Forecast')`). **Generalise the rule as: a hash or a
`toBe` is a claim about two things being equal, never a claim that either exists.**

**The normalisation itself can fabricate a difference, 2026-09-08** (`f5d51a3`/`c4626a7`,
forecast-auto-source-contract T5). Where the sweep's job is "prove the diff set is *exactly*
these N lines" rather than "prove no diff", the natural method is to strip the expected lines
and hash the remainder. Stripping a rendered line's **text** with `grep -v` leaves the blank
line that line appends, so two probes whose only real difference was the two expected lines
still hashed differently, and the first reading was "there is a third change". There is no such
change; `cat -s` on both sides resolves it. **Use `diff` as the authority on *what* changed and
the hash only to summarise it** — a hash tells you two things differ, never where, and a
line-oriented normalisation has to account for a rendered line's surrounding whitespace as well
as its text.


2026-10-21 (`5620fd8`, error-object-log-channel T1) added a masking case that is **not** drift:
`get_weather_imagery` prints `*Generated: <ISO ms>*`, the render-time wall clock, so base and branch
**never** match raw, even back to back (equal length 807, one-line diff). Mask that one line
(`\*Generated: [^*]+\*`) and the pair is md5-identical. Re-running does not help; masking does.

2026-10-27 (upstream-failure-iserror T5) added a **unit-axis vacuity** case. A sweep that runs every
probe under `WEATHER_UNITS=imperial` and `=metric` proves nothing about units on a path that prints
both systems: `get_wildfire_info` (`100 km (62.1 miles)`, NIFC and FIRMS) and the NWPS river path
(`0.7 km (0.5 mi)`) hashed **the same across the two unit systems**, not only base against branch.
Before counting the metric half of the matrix as coverage, diff imperial against metric on one side:
an identical pair means the axis was not exercised, and a unit change on that path needs a probe that
reaches a unit-dependent line (the Open-Meteo and EA river paths read `resolveUnitPreferences`).
**Imagery output has request-time lines and image bytes no hash can compare, 2026-12-06**
(composite-outline-layer T5; plan-review codex R2). Every `get_weather_imagery` reply prints
`*Generated:*` at request time, and a satellite reply prints `**Timestamp:**` at request time, so the
text never matches raw even back to back: mask both and pair radar by frame URL. For the image, a
whole-PNG pixel diff of a satellite composite is dominated by scan drift (an open-ocean map with no
outlines on either side differed in 45k pixels). Measure the layer under test directly instead: decode
the window each build fetches for that layer and count its pixels (outline pixels 0 → 7,445 at London),
then read the images (G11).

**Satellite since v1.69.14, 2026-12-07** (imagery-outline-claims T4; plan-review codex R2). The satellite
`**Timestamp:**` line above is gone: a satellite reply prints `**Scan time:** <ISO> (about N min old …)` from a
HEAD, and a composite's credit prints its own `Scan time …` / `Scan times … to …` sentence. Both move with the
clock and with GIBS server drift (G227). Mask `*Generated:*`, the scan-time line's time and age, and the credit's
scan sentence; what remains of a satellite diff is then only the lines the change meant to touch.

2026-12-06 (failed-lookup-border-fallback T4): NWPS answers HTTP 429 (`Rate limit exceeded`, service NOAA,
on stderr) after about 40 river calls in 15 minutes from one host; the river renders became the error block on one
side of a pair and then on both, so an identical hash over two error blocks was vacuous. `grep -c 'Found .* river
gauge'` on both sides before trusting a river match; on a 429, stop and re-run the pair after a backoff.

**A heading the fallback also prints is not a construct check, 2026-12-09** (noaa-observation-guards T4;
plan-review codex R3). `**Elevation:**`, `**Temperature:**` and `Historical Weather Observations` are printed by
the NOAA path *and* by MET Norway or Open-Meteo, so two fallback replies would pass a heading grep and hash
equal without reaching the NOAA code under test. On a multi-provider tool, the control is the **provider's own
attribution line** (`*Data source: NOAA National Weather Service (US)*`, `**Data source:** NOAA Real-time API`),
counted on both sides, then the construct.

**Status:** active, **extended 2026-08-27, 2026-09-02, 2026-09-03, 2026-09-29 and 2026-11-27**, **2026-12-06** (imagery request-time lines; per-layer pixel counts), **2026-12-07** (satellite scan-time masking) (RF-37: a back-to-back normals sweep hit Open-Meteo's archive rate limit on the second spawn, so the branch rendered the retrieval-failure note and the hash differed; re-running in both orders matched. Read the stderr for `Rate limit exceeded` before calling a normals diff real), **extended 2026-12-02** (gibs-tile-failures T3: a GOES GeoColor composite image differs between two processes of the **same** build a minute apart — 38% of pixels base against base — so a satellite image hash cannot be matched by an immediate retry; match the masked text and show the same-build drift instead), **re-run 2026-09-01**
(openmeteo-nullable-scalar-types T1–T3: the plan told the sweep in advance that
a probe landing on a wire null would differ from base by exactly the omitted
line and to record that as the fix, not drift — Sydney Heads (two `Peak Period`
lines) and Denver (one `Ammonia` line) did exactly that, while Paris and both
summary paths hashed identical with the constructs present; classifying before
comparing is what made a non-identical hash a pass rather than a retry),
**re-confirmed 2026-08-28**
(`95faae9`, issue-85 river coverage disclosure T2) — a second instance of the
subject-vacuity half, found the cheap way. The plan called for "a US point with
no gauge in radius"; the candidate picked for it, Nevada `39.00,-117.00`,
**returned 2 gauges**, so it could not express the construct at all. Memphis at
`radius: 1` reaches the branch, and the pair then hashed identical with the
construct grep non-zero on both sides. Confirming the subject *before* the sweep
cost one probe; discovering it afterwards would have invalidated the record.
Related: [G47] (the same vacuity where the output is a bare number, with a
positive control in place of the construct grep), [G37] (a driver that
constructs any service never exits without an explicit `process.exit(0)`, and
parallel drivers were what first made this feed drift look like NOAA rate
limiting), [G28] (a probe whose parse cannot see what it is looking for).

**A display cap can hide a construct the data actually has, 2026-09-17**
(wildfire-display-coherence T5). The construct is not always absent from the
*feed* — it can be absent from the *render*. The plan's suggested subject,
Sacramento `r=300`, carries a 97%-contained fire and so can express the
nine-cell bar; but `get_wildfire_info` shows only the nearest **five** fires at
default `detail`, and that fire is the **seventh**. The probe reported zero
95-99-band fires and the subject looked wrong when it was the *view* that was
narrow. Two other candidates each expressed one of the two constructs and never
both. **Sweep the parameter that widens the view — `detail`, a limit, a page
size — before rejecting a subject**: `detail="full"` turned the same coordinates
into the verified subject carrying both constructs. Corollary for the plan
author: "expected, given the live null share" is a claim about the feed, and the
acceptance criterion is about the report.

**A fixed run order turns a flaky upstream into a consistent "difference", 2026-09-29**
(`d7414c9`, imagery-fetch-bounds live pass). Not a hash sweep, but the same A/B shape: a
`composite: true` probe at Utqiagvik, run `main` then branch three times, gave `main` 3/3 images
and the branch 0/3, each branch failure a GIBS `500` on `Reference_Features_15m`. It looked like a
regression from the new `maxRedirects: 0`. Run branch-first, the split became branch 1/3 and
`main` 2/3, and a direct probe showed GIBS answering 500 intermittently to **every** axios
configuration, the default included. One plausible cause is that the first request of each pair
warms a GIBS cache for the second; that is not proven. **When an A/B probe of a live upstream differs, swap the
order before reading anything into it, and probe the upstream directly under both
configurations.** A difference that follows the position rather than the build is the upstream.

**Still flaking on 2026-11-15, and a retry inside one process converges** (imagery-ihdr-cache-bounds live
pass, branch `bc11c82`). Denver and London `composite: true` degraded on `main` and branch alike; `curl` of
the exact `Reference_Features_15m` tiles answered 500 or 200 at random, with and without the server's own
request header. A composite needs several feature tiles, so one 500 drops the whole map. Base tiles that
succeed stay in `BasemapService`'s 24 h cache, so retrying pass 1 **in the same process** converged in 4
(Denver) and 7 (London) attempts, after which the repeat call was measurable. A fresh process per attempt
never converges.

---

## G11 — Read the rendered output, not just the assertions

**Trigger:** finishing any feature that renders text a human will read — a
tool's output, and equally a script's own progress or summary line.

**Rule:** run the built dist against real coordinates and **read** the output
before tagging. Cover both unit systems and every provider path the change
touches. For a script, read what it actually printed and what it actually
wrote to disk; the exit code is not the acceptance.

**Why:** a whole class of defects is invisible to assertions because every
assertion passes: text that is internally contradictory, a count that disagrees
with the list beneath it, a quantity mislabelled in a safety line, duplicated
suffixes, and plain grammatical wrongness in generated prose.

**Verify:** each shipped feature's implementation notes in
`.devdocs/archive/completed/` record what was probed and what it showed.

**Evidence:** 2026-08-23 (`1997659`) — live output read
`No active weather alerts for your location in Philippines`; the bare feed name
is wrong in a prepositional phrase and no test could see it. Same rule caught
the v1.20.0 `**X** (X)` suffix duplication and a percentage contradicting its
own label.

Generalised 2026-08-24 (`eee2612`, changelog-link-refs T1): the new link-block
check printed `✅ … [Unreleased] → v1.24.0` built from the newest **tag** rather
than the base it had just parsed, so mid-release-prep it would have asserted the
block pointed at the old version while it pointed at the new one. Every case
passed and the exit code was 0; only reading the line caught it.

**Status:** active. This is the highest-yield entry in the file.

---

## G13 — A uniform-value fixture cannot test a "pick the most common" computation

**Trigger:** writing fixtures for code that selects a mode, majority, or maximum
— `mostly <severity>`, a top-N, a winning category.

**Rule:** the fixture must carry **at least two distinct values, and a
deliberate tie**. A fixture where every item shares a value exercises the
selection with a single candidate, so the comparison, the tie-break, and the
ordering are all unobservable — the test reads as coverage and is not.

**Why:** `remainderNote`'s severity mix was "covered" by four fixtures that were
uniformly `Moderate`. Flipping its tie-break from first-wins to last-wins
(`count > topCount` → `>=`) passed **all 2,508 tests**, while a real 3-vs-3 tie
flips the rendered line from `mostly Moderate` to `mostly Minor`. Uniform
fixtures are the easy default precisely because they make the *other* assertions
(counts, pluralisation) simplest to write.

**Verify:** mutate the comparison in the selection loop
(`src/handlers/alertsHandler.ts`, `remainderNote`'s `count > topCount`) to `>=`
and confirm at least one test goes red.

**Evidence:** 2026-08-24 — found by mutation testing during the
remainder-note-detail diff review; closed by `74b69ab`, which added a
clear-majority case and an exact-tie case. Both new cases also fail when the
loop is mutated to take the last severity seen rather than the most common.

**The same degeneracy hides on a *seam* rather than on a value, 2026-09-18**
(`7a5b9b1`, nws-alert-jurisdiction T1). A property asserting two bounding-box
predicates are disjoint — `isInUS(p) && isInNwsTerritory(p)` false for every
fixture — is vacuous at any coordinate no fixture occupies, and the coordinate
that matters is the **shared endpoint**. Boxes here are written with inclusive
comparisons on both sides, so two boxes that "touch" at `-65.2` (`<= -65.2` and
`>= -65.2`) are both true on that exact line: they overlap. The plan's own
mutation row predicted such a mutation would "stay green, by design — edges
touch, boxes do not overlap", and it did stay green, for the wrong reason. Where
a property is about the relationship between two ranges, put a fixture **on** the
seam and one just inside the gap, not only at the region centres. Shipped code was
unaffected (a real `0.05` gap), but the check that was supposed to defend it was
not defending it.


**The same degeneracy hides on the clock of a captured fixture, 2026-11-25** (`5adc9c5`,
marine-placeholder-zero T3). A row that freezes the clock over a committed capture discriminates only if the
mutated code gives a different answer *at that instant*. MTR/87,106 at 12:00Z had a 0 height and a 0 period, so
restoring the old three-field gate still returned `null` there and the row stayed green. The row only kills
that mutation at 2026-11-28T14:00Z, inside the one 14 s period interval. Pick the frozen instant from the
mutation, not from the capture time, and run the mutation to prove it.

**Status:** active, **extended 2026-11-25**. **Verify line re-run 2026-08-26** (cap-disclosure-accuracy
curation): mutating `count > topCount` to `>=` still turns exactly one test red
(`alerts-remainder-detail.test.ts` — *"resolves a tie deterministically, by
first appearance in the remainder"*), so `74b69ab`'s tie case still holds the
line. The same run applied this entry prospectively rather than forensically:
the two new fixtures in `alerts-national-cap.test.ts` were mutation-checked
*before* being committed (revert `countryLevel` → `shownCountryLevel`, confirm
both go red), which is the cheaper end of this lesson. Sharper instance of [G11]
— every assertion passes and the output is still wrong. Not lintable: only a
human can tell that a fixture is degenerate with respect to the thing it claims
to test.

---

## G14 — `update-docs-for-release.sh` runs the Vitest suite internally

**Trigger:** editing `scripts/check-doc-versions.sh` or
`scripts/update-docs-for-release.sh`.

**Rule:** never iterate by re-running the whole script. Extract the block you
are changing into a scratch harness — `awk` it out of the real file by its
sentinel comment so the two cannot diverge — and exercise every case there.
Run the real script only to confirm the pass and one deliberate failure.
**Capture the exit code and the output on that first invocation** — redirect to a
file and echo `$?` in the same command. There is no cheap second look, and
re-running it only to find out whether it passed costs another full suite.

**Why:** `update-docs-for-release.sh` runs the offline gate (`npm test`, unit +
integration, about 20 s) once at step 4 (`:166`), then invokes the checker at
step 9 (`:273`). The checker no longer runs the suite: it counts tests with a
collect-only run (`scripts/lib/collect-test-count.sh`, about 8 s), so each
checker invocation still costs seconds, not a sub-second edit loop. The release
script also writes files before it can abort ([G42]), so every real run needs a
throwaway worktree. A five-case truth table iterated against the real scripts is
minutes that a harness does in under a second. Both scripts ran a full suite,
live files included, until live-test-isolation (`ae94183`, `d51f1f4`, 2026-11-13).

**Verify:** `grep -n 'npm test' scripts/check-doc-versions.sh` prints nothing (the checker
collects, never runs), and `grep -nF 'TEST_OUTPUT=$(npm test' scripts/update-docs-for-release.sh`
prints exactly one line. Any other executing `npm test` in either script is a regression.

**Evidence:** 2026-08-24 (`eee2612`, `1aca484`, changelog-link-refs T1/T2) — the
implementation plan carried this as a written warning to the builder before the
work started, and it held: the seven-case truth table for the new link-block
rules (including the forced-empty tag set and the mid-release-prep exemption
with its control) ran standalone, and the real checker was invoked twice.

**Status:** active. Related: [G1] — the same "run the thing you are actually
changing, and read what it says" discipline, one layer up.

---

## G15 — A tag-keyed invariant cannot check the release it is being run for

**Trigger:** adding a verification rule keyed off git tags, release numbers, or
any marker that is created *after* the check runs in the procedure.

**Rule:** enumerate the moments the check actually executes and ask what the
marker's state is at each one. If the artefact under test has no marker yet at
the moment that matters, add a companion rule keyed off something that *does*
exist then — `package.json`'s version, the branch, the file itself. Guard the
companion on the marker being **absent**, so the two rules partition the cases
instead of double-reporting the same defect.

**Why:** `check-doc-versions.sh`'s R1 ("every tagged heading has a definition")
runs at `update-docs-for-release.sh:277`, step 9 of release prep — before the
human cuts the tag at step 4 of the printed "Next steps". The version being
released therefore has no tag, so it was the single version R1 could not check,
and the only one the run existed to verify. The exemption that lets the gate pass
on its own first run cast a shadow exactly the width of the new release: a
promoted heading with no definition reported `✅ CHANGELOG link block: 28
definitions` and exited 0 — the very drift the block was written to prevent.

**Verify:** per [G14], `awk` the link block out of the checker and run it against
a `CHANGELOG.md` whose newest heading has no matching definition, with
`PACKAGE_VERSION` set to that version and no tag for it. R4 must report
`is being released but has no link definition`; deleting the R4 block makes the
same case pass green, which is the shape of the original defect.

**Evidence:** 2026-08-24 — found by the changelog-link-refs diff review
(finding 1) by mutating the one case the gate could not see; closed by `1adc1cb`,
which added R4 beside R1. Two regression cases keep it honest: no-double-report
(tagged **and** missing → 1 error, not 2) and no-false-fail (version bumped with
no heading yet → 0).

**Status:** active. Related: [G12] — both are a checker reporting success over
the thing it does not actually look at.

---

## G16 — `git describe --tags` is ancestry-nearest and matches any tag shape

**Trigger:** deriving a release's previous version, or any compare base, from
git tags.

**Rule:** pass `--match='v*'` (or the project's release-tag glob). When another
part of the system independently computes "the newest tag", make both sides use
the same definition and say so in a comment — an ancestry-nearest emitter and a
version-sorted checker agree right up until someone cuts an odd tag.

**Why:** `git describe --tags --abbrev=0` returns the nearest reachable tag by
**ancestry** and considers **all** tag names, so a single `backup-before-refactor`
checkpoint makes it return that instead of `v1.24.0`. Release prep then writes
`[1.25.0]: …/compare/backup-before-refactor...v1.25.0` — a link that *resolves*
on GitHub and silently shows the wrong diff range, which no key-only check can
see. It also disagreed with `check-doc-versions.sh`'s R3, which reads
`git tag -l 'v*' --sort=-v:refname`.

**Verify:** `git tag tmp-probe && git describe --tags --abbrev=0` returns
`tmp-probe`, while `git describe --tags --abbrev=0 --match='v*'` still returns the
newest release tag; then `git tag -d tmp-probe`. Confirm the glob is still in
place with `grep -n 'describe --tags' scripts/update-docs-for-release.sh`.

**Evidence:** 2026-08-24 — changelog-link-refs diff review (finding 2),
reproduced in a throwaway clone; closed by `8adc053`. The glob also fixes a
quieter case: when only non-release tags exist, `LAST_TAG` is now empty, so D4's
`releases/tag/vX.Y.Z` fallback fires where the old code emitted a bogus compare
URL. The checking side is covered independently by R5 (`6a88ce4`), which rejects
a compare whose left side is not a release tag.

**Status:** active.

---

## G17 — A lazy optional import must memoise the in-flight promise, not just the value

**Trigger:** loading an optional module with a dynamic `import()` from anywhere
two or more callers can start concurrently — especially a fire-and-forget
startup loop.

**Rule:** assign the import **promise** synchronously, before the first `await`,
and return that same promise to every concurrent caller. Do the absence
classification and the one-time logging inside its shared rejection handler. A
loaded/`null`/`undefined` value memo handles *later* calls but does not coalesce
callers already in flight.

**Why:** every concurrent caller observes the value as `undefined`, starts its
own import, and runs its own rejection handler — so the "once per process"
warning fires once per caller. `src/index.ts` starts every saved-location
prewarm with `void blitzortungService.prewarmLocation(...)` and never awaits the
previous one, so any user with two saved locations exercises this on every
startup.

**Verify:** hold a mocked import behind a deferred rejection, start two callers,
release it, and assert the import factory and the warning were each observed
exactly once — `tests/unit/mqtt-optional.test.ts` contract 3.

**Evidence:** 2026-08-24 (`7101a5f`, optional-mqtt T1) — raised as a major
finding in the Codex plan review (R1) before implementation, and the live run
confirmed the shape: three saved locations, one warning.

**Status:** active. Related: [G20], which is the same file's other concurrency
trap and the one that actually shipped.

---

## G18 — `import type` erases at runtime but still requires the package at build time

**Trigger:** moving a TypeScript runtime dependency to `optionalDependencies`
while still importing anything from its bundled declarations.

**Rule:** distinguish the **published package** from a **source build**. The
emitted JavaScript can boot without the package; `tsc` cannot compile without
it. Document the opt-out only for the published package, and verify it by
installing a packed tarball with `--omit=optional` — never by building from a
source tree that still has the package present.

**Why:** `import type { X } from 'pkg'` emits no runtime import, which makes it
look as though the dependency is fully optional. It is not: TypeScript must
still resolve the declarations, and an isolated strict Node16 probe with the
package absent fails `TS2307: Cannot find module 'pkg' or its corresponding type
declarations`. A `README` that says `npm install --omit=optional` without
qualification therefore hands source-installers a red build rather than a
working server with one tool disabled.

**Verify:** `npm pack`, install the tarball into a fresh prefix with
`--omit=optional`, confirm `npm ls <pkg>` resolves nothing there, and run the
installed `dist/index.js`. Then confirm the opposite: `npm run build` from a
source tree without the package fails `TS2307`.

**Evidence:** 2026-08-24 (`6bfbbdb` / `ef97915`, optional-mqtt) — raised as a
major finding in the Codex plan review (R2) and independently reproduced. Every
documented command in `README.md` and `docs/CLIENT_SETUP.md` is consequently the
`npm install -g @dangahagan/weather-mcp --omit=optional` form, each carrying an
explicit source-build caveat.

**Status:** active. Directly relevant to the pending micro-dependency vendoring
work, which touches the same dependency block.

---

## G19 — A specialized tool has a second public path through `get_weather_summary`

**Trigger:** changing a handler, service, dependency, or error contract behind
any section `get_weather_summary` can render — `current`, `forecast`, `alerts`,
`air_quality`, `lightning`.

**Rule:** grep **both** the tool dispatch in `src/server/weatherServer.ts` and
the summary's own `switch` in `weatherSummaryHandler.ts`. Exercise the change through both
tools, and document both user-visible consequences. **Read what the summary
passes down before assuming the sub-tool's own default applies** — it does not
forward an absent parameter, it substitutes its own.

**Why:** preset membership differs between the two. `get_lightning_activity` is
absent from the default `basic` preset while `get_weather_summary` — which calls
the same handler through its `include` array — **is** in it. So a change to a
"tool that is off by default" can still be the thing a default install actually
experiences, and reasoning about the specialized tool alone gets the blast
radius wrong. The summary also catches per-section failures into a
`## <section> (unavailable)` block, so a thrown error surfaces very differently
there than it does from the tool.

**And the summary calls the same handler with different arguments, not with
the caller's.** `weatherSummaryHandler.ts` builds one `subArgs` object for every
section, and `const detail = validateDetail(typedArgs.detail, 'summary')` makes
its default detail **`summary`**, not the `standard` that `get_alerts` defaults
to on its own. So a change gated on detail level can be *invisible* through the
summary at its default while being live through the specialized tool — the two
paths render different branches of the same handler. `subArgs` also blanks
`compare_models` and `ensemble_spread` outright. "Same handler, therefore same
output" is the wrong inference; the right one is "same handler, different
arguments, so check which branch each path lands in".

**Verify:** search `SummarySection` and the summary switch, then drive the
changed section through both MCP tools against the built dist — and drive the
summary at an **explicit** detail level as well as at its default, comparing the
two in one run.

**Evidence:** 2026-08-24 (optional-mqtt) — raised as a minor finding in the
Codex plan review (R3). It corrected the design plan's framing (which called
lightning "a tool that is switched off"), added a test contract, and added a
built-dist probe that would otherwise have been missed entirely.

**Broadened 2026-09-03** (`6345182`, japan-alerts T10) with the half that is
about **dependency injection rather than arguments**. Routing reaches the
summary automatically; a *service* does not. Adding a trailing optional
parameter to `handleGetAlerts` is safe by construction at every existing call
site — which is exactly why the summary's own call site is easy to miss: it
compiles, every test passes, and the new branch is simply never taken from that
path. Both cross-vendor prep-review legs filed it independently as this plan's
only blocker. Proved by running the built dist both ways: with the parameter
threaded a Japanese point rendered JMA and Google's `isKeyAvailable()` was never
called; with it omitted, Google **was** contacted for the same point. So the
grep is two greps — `src/server/weatherServer.ts` for the dispatch **and**
`weatherSummaryHandler.ts` for the summary switch — and the acceptance check is
that both chains pass the new argument, not that the build is clean.

**Status:** active. **Re-verified live 2026-08-25** (`99ba469`,
lightning-safe-message-coherence T5): under the genuine default preset the
server exposes 6 tools — `get_lightning_activity` **absent**,
`get_weather_summary` **present** — and the summary rendered the changed
lightning text in four safety states. Getting that probe honest required [G26]:
the first attempt ran from the repo root and silently tested the `full` preset.

**Broadened 2026-08-26** (`f2bb40e`, cap-disclosure-accuracy T4) with the
`subArgs` half above. The implementation plan asserted that
`get_weather_summary` "passes no `detail`, so it renders at the `standard`
default" and built its live probe on that; the probe came back with **no
disclosure line at all** and would have read as a clean negative ([G28]) had the
plan's expected shape not been asserted first. The summary was rendering the
`detail === 'summary'` counts branch, where the changed line has never existed.
Re-run at an explicit `detail: 'standard'`, both paths disclosed the same
corrected count in the same run. The plan's premise was wrong, not the code —
which is the point: this is a claim a plan can state confidently and get
backwards, because it is invisible in the summary's own `switch`. Lint candidate
— a test asserting `subArgs.detail` for each section would pin it mechanically.

**Superseded 2026-09-24** (`6a68911`, tool-schema-truth T1): the paragraph below
describes the old spread. `subArgs` is now an allowlist of the resolved
coordinates, `detail`, the seven unit keys and `source` (each only when sent),
plus `days` for the forecast. Nothing else reaches a section, so
`include_fire_weather` no longer passes through. The lesson still stands: read
what the summary builds, and do not infer it. See [G85].

**Sharpened 2026-08-27** (`ffe8e6b`, issue-82 display-band-coherence T6) — **the
"substitutes its own" half is true of exactly seven keys, and guessing which is
how a plan gets the blast radius wrong in the other direction.**
`weatherSummaryHandler.ts:111-125` **spreads the caller's `args` first** and then
overrides only `latitude`, `longitude`, `location_name`, `city_name`,
`compare_models`, `ensemble_spread` and `detail`. Everything else — `units`,
`units_*`, `include_fire_weather`, `source` — **passes straight through**,
confirmed live: `units: 'metric'` renders `16.1 km (clear)` inside the summary's
current section. So the rule is not "the summary substitutes its own arguments"
but "the summary overrides seven named keys and forwards the rest": read the
override list, do not infer it in either direction.

And the `detail` hazard only bites sections that *read* `detail`.
`currentConditionsHandler.ts` never reads it at all (its single match is the
comment `// Cloud cover details`), so for that section the summary's default
`summary` and an explicit `standard` render identically — which is why the T6
probe could assert the same string at both levels rather than finding the
counts-branch surprise the 2026-08-26 entry above records for alerts. **Check
whether the section under test reads `detail` before predicting that the two
paths diverge.**

**Re-verified 2026-08-28** (`de592f6`, issue-83 absent-strike-distance) — and worth
noting that the Verify line does **not** require a live probe. That plan forbade
one (the state is unreachable through `filterStrikes`, and per [G30] a first
lightning probe reports zero strikes anyway), yet the summary path was still
driven for real: a scratch driver stubbed `blitzortungService` on the built dist
and called `handleGetWeatherSummary` directly at its default `detail` and at all
three explicit levels. All four rendered the changed lines identically
(`**Nearest Strike:** distance unavailable`, no `0.0 km`, no `undefined`). The
implementation plan had *inferred* both paths agreed, on the sound-looking
ground that the statistics lines sit outside any `detail` gate — which is exactly
the inference the 2026-08-26 entry above records getting backwards for alerts.
**A fixture-driven drive of the summary handler costs a minute and replaces the
inference; "no live probe allowed" is not a reason to skip it.**

**The second path exists in the *schema* too, 2026-09-02** (`b4b18a3`,
noaa-forecast-horizon-disclosure T4) — **and a docs task that qualifies one
tool's parameter leaves the summary's declaration contradicting it.** Every
parameter the summary forwards is declared **twice** in `TOOL_DEFINITIONS`: once
on the specialized tool and once on `get_weather_summary`. When the NOAA
forecast-horizon plan corrected `docs/TOOLS.md`'s `days` entries for both tools,
`src/index.ts:332` already read `1-16 for global, 1-7 for US NOAA` while `:478`
read a bare `(1-16, default: 7)` — so the summary's pre-call contract said one
thing and its own docs page said another, on a parameter whose post-call
behaviour is identical through both tools. The plan had deferred `:478` on the
reasoning that `:332` "is already accurate and `:478` is left with it"; accuracy
is not inherited between two independent strings.

Note the tier argument that made the deferral look principled and is wrong: a
risk floor covering `TOOL_DEFINITIONS` **forbids `light`**, it does not forbid
the edit. On a plan already at `standard` the floor is satisfied and touching one
description string buys no extra ceremony. **Check whether the floor is actually
costing anything before deferring on it.**

**Verify:** for any parameter the summary forwards,
`grep -n "description: '" src/server/weatherServer.ts` and read the specialized
tool's declaration against the summary's. They should
express the same constraint or say why they differ.

**Evidence:** raised as `copilot-R1` in the plan review, re-rated to minor by
triage, accepted by the owner at `/run-plan`'s opening and landed in T4.


**Live-probe limit (2026-11-11, `plan-alert-territory-trim-cancel` T6; revised 2026-12-04, plan-summary-known-country):**
the summary passes a saved or geocoded country to `handleGetAlerts` as a known country (`knownCountryCode`), read in
step 1, so a saved point routes the same in both tools whatever the reverse lookup answers. A live probe of a saved
location still routes the same on a base before that fix and after it, because live the lookup agrees. A difference
needs a lookup that answers no country or disagrees: prove it in the unit rows
(`tests/unit/weather-summary-known-country.test.ts`) and say so in the QA record.

**Banner-gated summary paths (2026-12-06, plan-lookup-failed-alerts-fallthrough T3):** `handleGetWeatherSummary`'s
`criticalAlertBanner` argument (13th, positional) gates both the banner and the shared country-lookup stand-in
(`weatherSummaryHandler.ts:281-289`, `:310`); production passes `true` (`weatherServer.ts:1039`). A summary test that
omits it exercises neither, and still passes. The obvious proofs that the banner ran do not tell the two cases apart:
the alerts section itself makes an `/alerts/active` request and calls the lookup once. **Prove it with a count only the
banner moves** — `getAlerts` called twice (banner, then section) — and run the test once with the argument `false` to
see it go red. Measured: a subagent's four rows passed with the banner off until the count was added (`93c3a7a7`).

**Extension (2026-12-24, past-weather-small-faults).** A shared helper has the same second path. The
fix for past weather was one line in `finiteSampleAt` (`src/utils/finiteSample.ts`), which the daily
forecast also reads, and so does the summary, with marine, normals and solar beside them. Before
changing a shared helper, list its callers and compare an answer of each.

---

## G20 — Never introduce an `await` between a synchronous guard flag and the check that reads it

**Trigger:** adding any `await` inside a method that guards concurrent entry
with a plain boolean — `if (this.isBusy) { wait } ... this.isBusy = true`.

**Rule:** the assignment must remain in the **same synchronous run** as the
check. Before inserting an await above it, move the awaited work to the caller
and pass the result in. If you cannot, the boolean is no longer a guard and the
method needs a real single-flight promise instead.

**Why:** such a guard is sound only because no other caller can interleave
between the check and the assignment. One `await` in that window lets every
concurrent caller past: each sets the flag and each performs the guarded work.
Here that meant three MQTT broker connections instead of one, with two clients
orphaned — still connected, still holding `message` handlers — because each
attempt overwrote `this.client`. **Nothing in the test suite could see it**: all
2,511 pre-existing tests plus the seven new ones passed while the branch was
opening three connections. It was found only by counting
`Connecting to Blitzortung MQTT broker` lines in live stderr.

**Verify:** stub the connection factory, start two concurrent callers, and
assert `connect()` was called exactly once —
`tests/unit/mqtt-optional.test.ts` contract 8. Reinstating the bad placement
fails that test and **only** that test.

**Evidence:** 2026-08-24. Introduced by `7101a5f` (resolving the optional module
inside `ensureConnected`), shipped green, caught by reading live output during
T4, fixed in `30ad5cf` by resolving in `subscribeToLocation` and passing the
module in.

**Second instance (2026-10-11, `7f67a51`):** the same split in its write-side form — read a map, `await` a broker round trip, then delete what was read. `BlitzortungService`'s idle prune and LRU eviction deleted tracking only after the UNSUBACK, so a query in the gap re-stamped a topic the broker was dropping and reported coverage without it. Both now delete before calling `unsubscribe`, in one synchronous run; `tests/unit/blitzortung-prune.test.ts` contracts 2–4 pin it (moving either delete back below the `await` turns them red), and the live reproduction is [G136].

**Status:** active. Related: [G17] (the same file's other concurrency trap),
[G11] — this is the sharpest instance yet of the exit code not being the
acceptance — and [G100], the same mechanism one layer up: there the `await` sits
between a read and the write that depends on it, and the module it reads through
being fully synchronous does not help.
**Extended 2026-11-10** (`ef973a6`, lightning-reconnect-coverage T1): `ensureConnected` now has a
**third** guard in the same synchronous run — a client that exists but is neither connected nor
connecting (mqtt.js is reconnecting it) is waited on, never replaced, so `mqtt.connect` runs only
when `this.client` is null. Lock: `tests/unit/lightning-reconnect-coverage.test.ts` C6 (three
queries during a reconnect, one `connect` call).

---

## G21 — Re-importing under `vi.resetModules()` is not the module you imported at the top

**Trigger:** writing a test that uses `vi.resetModules()` plus a dynamic
re-import to reset module-level state, or `vi.doMock` with a factory that
throws.

**Rule:** three things, all learned the hard way:

1. **Class identity is per-epoch, transitively.** A class imported at the top of
   the test file will never satisfy `instanceof` against an error thrown by a
   freshly re-imported module, because that import re-resolves *its* imports
   into new class objects too. Re-import the error module (and `logger.js`, for
   spies to observe the same singleton) **inside** the same reset epoch and use
   those references.
2. **A `vi.doMock` factory cannot deliver a coded error.** Vitest's mocker wraps
   whatever the factory throws in a *new* `Error` — the stock "top level
   variables" hoisting warning, which fires even when nothing is hoisted — and
   moves the original to `.cause` **without copying custom properties**. So
   `err.code` is `undefined` at the code under test, and any
   `code === 'ERR_MODULE_NOT_FOUND'` branch is unreachable through that route.
3. **Re-importing re-runs module bodies, including singleton construction.** If
   a module ends in `export const x = new Thing()` and that constructor starts
   an un-`unref`'d `setInterval`, every case leaks a live timer. Wrap only
   `resetModules()` + the `import()` in `vi.useFakeTimers()` and switch back
   immediately — the timers land on the fake clock and are abandoned, and the
   test body still gets real timers for genuine timeout races.

**Why:** each of these produces a confusing failure that looks like a bug in the
code under test — `expected MqttUnavailableError to be an instance of
MqttUnavailableError`, a classification branch that "does not work", or a suite
that reports green and then hangs.

**Verify:** `tests/unit/mqtt-optional.test.ts` — its file header documents all
three and its helpers implement the workarounds.
`tests/unit/tool-config.test.ts:31-34` is the simple precedent that hits none of
them, which is why it is a misleading model on its own.

**Evidence:** 2026-08-24 (`dbcefd8`, optional-mqtt T3), **Vitest 4.1.11**.
Points 1 and 3 cost real debugging time; point 2 required a scoped
`Error.prototype.code` getter bridging to `.cause` to make the branch reachable
at all.

**Status:** active, **version-stamped**. Point 2 in particular is tied to
`@vitest/mocker` internals — re-run the Verify line after any Vitest major
upgrade, and retire that clause if the wrapper stops discarding `.code`.

---

## G22 — Re-measure a published number at the scope you publish it

**Trigger:** putting a measured quantity — package counts, sizes, timings — into
`README.md`, `CHANGELOG.md`, or an issue — **or copying a count out of a design
or implementation plan into a code comment, a doc line or a commit body.**

**Rule:** measure it again, in the form the reader will reproduce, before
writing it down. Prefer the number the tool itself reports over one you derive.
A figure inherited from a design document is an assumption, not a measurement.
That holds for a count a plan states about the code as much as for a benchmark:
a plan is written before the work and nothing re-checks its arithmetic, so the
executor is the last reader who can. Measure it with the one-line grep and write
what you measured.

**Why:** the same quantity legitimately differs by scope, and the discrepancy is
silent. The optional-`mqtt` design plan measured `110 → 72 packages, 38 removed`
and that figure did not reproduce anywhere: a dev tree gave `158 → 117` (41 by
name, 42 by tree path, because `find` over hoisted directories misses nested
copies), while a fresh install of the packed tarball — the thing a user actually
runs — gave **`163 → 121`, 42 removed**. Three methods, three answers, and `38`
was about to ship in the changelog and the README.

**Verify:** for package counts, install the packed tarball into a fresh prefix
both ways and quote npm's own `added N packages` line, which is what the user
sees in their terminal.

**Evidence:** 2026-08-24 (`9b61494` / `ef97915`, optional-mqtt T4) — caught as
amendment A8 during `/run-plan` when the declaration finally existed to measure
against; the design plan's `## Context` was corrected rather than copied
forward.

**Status:** active. Sharper, numeric instance of [G11].

---

## G23 — `ERR_MODULE_NOT_FOUND` and `MODULE_NOT_FOUND` are different codes from different loaders

**Trigger:** classifying a failed dynamic `import()` by `error.code` to decide
whether a package is absent.

**Rule:** `ERR_MODULE_NOT_FOUND` is the **ESM** loader failing to resolve a bare
specifier — that, and only that, is the `--omit=optional` case. A CommonJS
package (no `"type": "module"`, a `"main"` entry) that resolves but then fails to
require one of *its own* dependencies throws `MODULE_NOT_FOUND` instead, from
inside the CJS loader. Checking only the first is correct for "did the installer
skip this package?" and silently wrong for "is this package usable?". Decide
which question you are asking, and never let the second one fall through to a
caller that returns an empty result.

**Why:** `mqtt` is CommonJS. The optional-dependency work classified absence on
`ERR_MODULE_NOT_FOUND` and rethrew everything else raw, where
`getLightningStrikes`'s pre-existing `catch` turned it into `return []` — which
renders as `## 🟢 Safety Status: SAFE (LIMITED DATA)`, `Total Strikes: 0`. A
green safety verdict assembled from a module that never loaded, on the one tool
whose whole point is a hazard. The two codes look interchangeable and are not,
and the difference only appears with a *damaged* install rather than an absent
one — a state no test had reason to construct.

**Verify:** `mv node_modules/<pkg>/node_modules/<dep> ...hidden`, or overwrite
the package's `main` file with a syntax error, then read `error.code` from a
dynamic import. It is `MODULE_NOT_FOUND`, not `ERR_MODULE_NOT_FOUND`.

**Evidence:** 2026-08-25 (`f523adb`, found by `/diff-review` on
`feat/issue-73-optional-mqtt`) — reproduced both ways against the built dist
installed from a packed tarball. Fixed by giving the load failure its own
`MqttLoadFailedError` with its own remedy, since telling someone to reinstall
without `--omit=optional` when they never omitted it points at the wrong fix.

**Status:** active. Related: [G4] — a module that fails to load is not an empty
feed; [G24].

---

## G24 — Making a dependency optional converts a boot failure into a runtime result

**Trigger:** moving any runtime dependency behind a lazy `import()`, for any
reason.

**Rule:** a static top-level import fails **loudly at startup** for every reason
the module might be unusable — absent, corrupt, half-installed, incompatible. A
lazy import narrows that to whichever reason you explicitly classify, and routes
every other reason into whatever the call site's `catch` already does. Before
landing the change, enumerate the states the static import used to catch and
check each one against the new call path. On safety data the question to ask is
"which of these now renders as a normal result?"

**Why:** this is the trap underneath [G23], and it generalises past `mqtt`. The
optional-dependency plan reasoned carefully about *absence* — it is in the
design's `## Verification`, it has four test contracts — and never asked what
else the static import had been catching. Before the change a corrupt `mqtt`
meant the server did not start and `tools/list` never answered; after it, the
server booted cleanly and answered a lightning query with a green banner. The
change that made the failure survivable is what made it silent.

**Verify:** with the package installed but deliberately corrupted, call the tool
and **read the rendered output** — not the exit code, not the logs.

**Evidence:** 2026-08-25 (`f523adb`) — the diff review's only major finding. The
whole gate stayed green throughout: `tsc` clean, 2,519 tests passing, `npm
audit` clean, and no unit test could observe it, because the suite mocks the
package.

**Status:** active. Related: [G23], [G20], [G11].

---

## G25 — A re-invoked mock proves your memo retried, not that a retry can succeed

**Trigger:** asserting that a failed dynamic `import()` is "retried, not cached",
using a mocked module factory.

**Rule:** Node caches a module that failed to load, so re-importing the same
specifier in the same process replays the same rejection no matter what your own
memo does. A `vi.doMock` factory is re-invoked on every import and hides that
entirely, so a green "it retried and then succeeded" assertion can coexist with a
process that can never recover. Keep the **memo** claim ("we do not cache the
absence") separate from the **outcome** claim ("a repaired install heals without
a restart"), and never publish the second on the strength of a test that only
establishes the first.

**Why:** the optional-`mqtt` loader deliberately leaves its memo `undefined`
after a load failure so the next caller retries, and test contract 4 proves it
by watching an `attempts` counter go 1 → 2 and then succeed. On that evidence
"repairing the install takes effect without restarting the server" was written
into `docs/ERROR_HANDLING.md` and `CHANGELOG.md`. It is false: a server started
against a corrupted `mqtt`, with the package repaired underneath it while
running, still returned the load-failure error on the next query. Our code did
retry; Node returned the cached rejection. The mock was more forgiving than the
runtime, and the assertion that passed was not the claim that shipped.

**Verify:** run the built dist against a genuinely broken package, repair it on
disk while the process is still running, and call the tool again.

**Evidence:** 2026-08-25 — caught during `/diff-review` by probing a claim
written minutes earlier; all three copies corrected to say a restart is needed.

**A *resolved-but-badly-shaped* import is a different case from a rejected one,
2026-09-03** (`b3f4c37`, japan-alerts T3). The retry above is observable only
because a **rejected** `import()` is not cached by Node, so `vi.doMock`'s
factory is re-invoked and an `attempts` counter goes 1 → 2. When the import
*succeeds* and merely resolves to a badly-shaped module — an empty array where a
table was expected, a non-array export — Node installs a real module record, and
**Node's own cache, not the mocker, governs the second call**: the factory is
not re-invoked and `attempts` stays 1. A test written on the assumption that the
mqtt-style pattern applies uniformly asserts the wrong number and fails. The
correct claim for the resolved case is not "our memo retried" but "our code
re-validates and re-rejects on every call rather than trusting a one-time-cached
bad shape" — a different property, and the one worth having.

**Status:** active. Related: [G21] (the same file's mock/runtime divergences),
[G11], [G23].

---

## G27 — Restore a mutation with a file copy, never `git checkout --`, while the fix under test is uncommitted

**Trigger:** mutation-testing a change that is not yet committed — proving a new
test is real by breaking its subject and watching it go red.

**Rule:** back the file up (`cp`) before mutating and restore from that copy.
`git checkout -- <file>` restores to **HEAD**, which silently discards every
uncommitted change in that file, including the fix you were validating. If the
mutation loop is scripted, make each step's anchor assertion fail loudly rather
than pass silently, so a lost edit surfaces on the next iteration instead of
being reported as a passing mutation.

**Why:** the failure is invisible in the moment — the mutation *does* go red, the
restore *does* succeed, and the tree looks clean. What is gone is the change under
test, so every subsequent mutation runs against the unfixed code and its results
mean something different from what the table records.

**Verify:** edit a tracked file without committing, run
`git checkout -- <that file>`, and confirm the edit is gone with no warning.

**Evidence:** 2026-08-25 (v1.25.1, lightning-safe-message-coherence diff review) —
a four-mutation loop restored with `git checkout --` after each step. The first
restore discarded the uncommitted predicate fix; the second mutation's Python
anchor assertion then failed to match, which is the only reason it was caught.
The mutation evidence survived, but only by luck: the accidental clean-tree run
happened to be a valid proof of the un-fixed case.

**Re-verified the hard way 2026-09-03** (critical-alert-banner T1). Mutating
`src/config/displayThresholds.ts` to widen the gate, then restoring it with
`git checkout -- src/config/displayThresholds.ts`, **deleted the entire new
`criticalAlert` block** — the file was tracked but the block was uncommitted, so
the checkout restored `main`'s version, not the pre-mutation one. Caught only by
the post-mutation control run reporting 18 failures where 0 were expected. The
entry's rule was known and written down and was still the thing that went wrong,
because `git checkout --` is muscle memory. The control run is what makes the
trap cheap: **always end a mutation sweep by re-running the suite on the restored
tree and asserting it is green**, not merely by restoring.

**A mutation that turns the controls red too is broken, not discriminating**
(2026-09-24, analytics-endpoint-hardening T2). A scripted splice that moved a `throw`
block above the chain it was meant to precede also moved it above the
`const hostname` declaration it reads, so every row, the accepted endpoints
included, went red on a TDZ `ReferenceError`. Read *which* rows went red, not how
many: a mutation's red set should sit inside the contract it targets, and a red
row among the controls means the mutant does not run.

**A before-fix control for a fix that a predecessor task already committed is a copy mutation, not a
stash** (2026-12-06, jma-numeric-references T2, plan-review codex R4). `git stash` saves only the
changes relative to HEAD, so a fix in HEAD stays on and the "before" run tests the fixed code. Back up
the file, remove the fix at its call site, run the control, and restore from the copy.

**Status:** active. Lint candidate — a mutation helper that snapshots and restores
by copy would close it mechanically.

---

## G28 — A probe that fails validation reports as a clean negative, not as an error

**Trigger:** writing a live probe or QA driver that parses a rendered report and
branches on what it finds.

**Rule:** when a parse returns null/empty, print the raw response before
concluding anything. A tool call rejected by input validation returns an error
string, not a report — and a parser looking for `**Total Strikes:** (\d+)` finds
nothing in it and yields the same `null` it would yield for a genuinely quiet
sky. Assert the *shape* you expected, not merely the absence of what you were
counting.

**Why:** the two outcomes are opposite in meaning and identical in the driver's
output. "No convection anywhere in four regions" is a plausible-looking result
that ends a QA pass early with a false negative recorded as an observation.

**Verify:** call `get_lightning_activity` with `radius: 800` (the validated range
is 1–500) and confirm the response contains no `**Total Strikes:**` line at all.

**Evidence:** 2026-08-25 (v1.25.1 QA pass) — a storm-locating driver passed
`radius: 800`; all four seed regions returned validation errors, the parser
reported `total=null` for each, and the driver concluded "NO CONVECTION FOUND".
Florida was in fact producing 62 strikes within 500 km at that moment.

**Broadened 2026-08-26** (`21928d3`, issue-78-log-level-numeric T1) — the same
rule, in the opposite direction: a *doubled positive*, not a clean negative. A
sweep of `parseLogLevel` reported **two** `Invalid LOG_LEVEL:` warnings per
invalid value where the contract says exactly one. The code was right and the
probe was wrong: importing `dist/utils/logger.js` to reach the exported parser
also runs the module body, which ends in `export const logger =
createDefaultLogger()` and parses the same variable — so the probe's own import
warned once before the probe's explicit call warned again. Dumping the raw
stderr, as this entry's Rule says, showed two identical lines and made the cause
obvious in seconds. **The general form:** a module that exports a pure function
*and* calls it at load time will run that function's side effects once per
import, so a probe that imports it to call it counts them twice. Probe the
singleton the shipped code actually uses.

**Broadened again 2026-08-27** (`cd0f317`, wildfire band-rounding T3) — the
third direction: a **false positive**, where a parse that does not model the
domain reports correct output as a defect. A live Boise probe printed
`**Distance:** 2.7 km` and `**AWARENESS**`, which reads as an obvious
contradiction — 2.7 km should be the most dangerous tier. It was not a defect.
The tier keys on the nearest **uncontained** fire, the 2.7 km fire was 100%
contained and excluded, and the report said so in its own words two lines above
the tier. The parser had taken the *first* `**Distance:**` line, which is the
nearest fire overall, not the one the tier is computed from. **The general
form:** whenever the value under test is computed over a *filtered* subset, a
parse anchored on the first row of the unfiltered list will disagree with it
legitimately — anchor on what the code anchors on, or read the report ([G11])
before calling it a regression. Nearly reported as a live defect on a correct
build.

**Broadened again 2026-08-27** (`a734bf0`, issue-82 display-band-coherence T5) —
**a fourth direction: a capture group too narrow to see the difference, which
renders incoherence as coherence.** A seam sweep asserted that one printed value
never carries two category labels, capturing the label with
`/\*\*Category:\*\* (\S+)/`. `(\S+)` stops at the first space, so
`Unhealthy for Sensitive Groups` and `Unhealthy` both captured as `Unhealthy` —
and the set-size-1 assertion passed over a genuine collision. Measured: under the
pre-fix rule a printed `150` maps to
`{Unhealthy for Sensitive Groups (Orange), Unhealthy (Red)}`; the wide capture
sees 2, the narrow capture sees 1. The sweep was blind at exactly the threshold
the change's headline example used, and every other threshold *did* go red, so
the suite looked thorough. **This codebase's ladders are mostly multi-word**
(`Very High`, `Unhealthy for Sensitive Groups`, `moderate drying power`,
`dense fog`), so a single-token capture is almost always wrong here: capture to
end of line, and prefer including the trailing colour/qualifier so two rungs
sharing a first word stay distinguishable. Sharper than "assert the shape you
expected": here the shape was asserted and the *parse* could not represent the
difference the assertion was about.

**Two parser slips of the same family, 2026-09-01** (`2e7de75`,
marine-sea-state-taxonomy T5 driver), both of which reported *correct* output
as disagreement: a character class of emoji markers written without the `u`
flag (`/^[🟢🟡🟠🔴🟣] \*\*/`) matches half a surrogate pair and finds no legend
row; and a greedy trailing capture `\((.+)\)$` on the wave line swallowed the
rung's own parenthetical, yielding `wavelets` for `(Smooth (wavelets))`. Both
are the multi-word-ladder lesson above in a new coat: this codebase's names
contain parentheses as well as spaces, and its markers are astral-plane
code points. Match names against the table's own name list, and `startsWith`
the marker rather than classing it.

**Recurred 2026-09-24** (metar-fosberg impl plan, T2 step 6): the plan itself
specified `/^\*\*[🟢🟡🟠🔴] Fosberg …$/m` with no `u` flag, so the test it
prescribed could never match correct output. The cross-vendor plan review caught
it before the run (gemini R1, reproduced in node); the shipped locks use `/mu`
(`dc2b760`, `de5c6ff`). The trap survives into plan text, not only into drivers
— a plan that writes a regex over the emoji markers must write the flag.

**Status:** active, **broadened 2026-08-26, twice on 2026-08-27, 2026-09-01, and recurred 2026-09-24**. Same family as
[G10]'s vacuous-hash half — a failed or mis-scoped measurement that renders as a
clean result — its mirror, a correct result that renders as a failure, and now a
parse too coarse to represent the failure at all.
Not lintable: only the probe's author knows what shape the response should have
had.

---

## G29 — Correcting a published threshold table means grepping the whole doc set, then classifying every hit

**Trigger:** rewriting a published band, threshold, or category table — the
lightning safety bands, the wildfire AWARENESS bands, an AQI or UV table.

**Rule:** before declaring the docs touch-set complete, `grep -rn` the repo for
the **old endpoint strings** and classify every hit as **live reference** or
**frozen history**. Rewrite the live ones; leave the frozen ones alone. An
unexpected live hit is a stop-and-ask, not a silent extra edit.

**Why:** the same table is copied into places a per-page docs map does not
reach, and the two classes need opposite treatment. Rewriting a table inside a
shipped `## [X.Y.Z]` changelog entry falsifies the record of what that version
actually shipped — the bindings' `<user-docs>` list does not include
`CHANGELOG.md` at all, and the new `[Unreleased]` entry supersedes the old text
in the same file anyway. But missing a *live* copy leaves a reader classifying a
report by a table the code no longer honours, which is the whole defect being
fixed. Neither failure is visible from the page you set out to edit.

**Verify:** `grep -rn --exclude-dir=node_modules --exclude-dir=dist -E
'>50 ?km|16-50 ?km|8-16 ?km|<8 ?km' .` and confirm every hit is accounted for by
class.

**Evidence:** 2026-08-25 (`3d85370`, issue-80 lightning band rounding T4) —
raised as `codex-R2` and re-rated to a note by `/plan-triage`, which rejected the
proposed edit and kept the discipline. The grep returned four classes from one
pattern: `docs/TOOLS.md:698-701` live (rewritten), `CHANGELOG.md:522-525` frozen
inside `## [1.5.0] - 2025-11-09` (left alone), `CHANGELOG.md:394` and
`docs/TOOLS.md:817` the **wildfire** AWARENESS band belonging to a different plan
in the same sequence, and four `it()` titles in a test file that is a lock and
must not be edited. Only one of the four was this plan's work, and no per-page
docs map would have surfaced the other three.

**Sharpened 2026-08-27** (`cd0f317`, wildfire band-rounding T4) — **the grep
pattern is itself a place to miss a hit.** The plan's pattern
(`\(<5 ?km\)|\(5-25 ?km\)|…`) did not match `docs/releases/CHANGELOG.md:30-33`,
which writes the same band as `(< 5 km)` — a space after the `<`. Raised as `R4`
by the plan review and confirmed: one frozen file, four unclassified lines. The
same table gets typed with and without spaces around `<`, `-` and `km` across
years of entries, so **write the pattern with `?` on every separator**
(`\(< ?5 ?km\)`) and re-run it after editing, not only before. The action for
that hit was still "leave" — `docs/releases/CHANGELOG.md` is the frozen
historical copy ending at 1.6.0 that the bindings say never to write to — so a
missed hit here would have cost nothing; the next one may not be frozen.

**The plan's own classification table can be incomplete, 2026-09-02**
(`b4b18a3`, noaa-forecast-horizon-disclosure T4) — [G12]'s lesson, on this
entry's artifact. The plan enumerated seven classes for
`16 ?days|1-16|up to 16|156 ?hours`; the post-edit re-run returned live hits the
table never listed, including seven in `src/services/openmeteo.ts`, one in
`src/config/displayThresholds.ts` and one in `src/handlers/marineConditionsHandler.ts`.
Every one classified cleanly — they are **Open-Meteo-scoped**, and `1-16` is
*true* of that path — so none was a stop-and-ask, but a builder trusting the
table would have believed the sweep complete without ever running it. **Re-derive
the classification from the grep's own output, not from the plan's table**, and
note that a range string can be simultaneously a false claim on one provider path
and a correct one on another: the class is per *hit*, not per *string*.

**Status:** active, **sharpened 2026-08-27**, **extended 2026-09-02**. **Re-run 2026-09-01** (`2e7de75`, marine-sea-state-taxonomy T5) on the marine legend table itself: four live classes edited or regenerated, four frozen (`CHANGELOG.md` v1.25.6 and v0.6.0 entries, `GOTCHAS.md:1392` — this file's own evidence text — and a different feature's `Extremely dangerous` string in `thermalStress.ts`) left alone; no unexpected live hit. Plans 2 and 3 of the band-rounding
sequence have now landed (wildfire `cd0f317`; river/marine `028b750`). Plan 3's
grep returned **no unexpected live hit**: two live `docs/TOOLS.md` lines edited,
one live `README.md` row with no thresholds to correct, and four frozen
`CHANGELOG.md` entries plus three captured `examples/` lines left alone. Note
that plan 3 had **no wrong table to fix** — neither tool publishes a threshold
table — so the grep's whole value there was proving the absence. Plan 4 (the
non-safety sites) corrects real tables next.
Not lintable: only a human can tell a live reference from a frozen record.

---

## G30 — A zero from the first lightning probe of a point is no evidence of a quiet sky

**Trigger:** writing a live probe, QA driver, or smoke test that calls
`get_lightning_activity` (or `get_weather_summary` with `include: ['lightning']`)
looking for real convection.

**Rule:** warm the points first, **keep the same process alive**, wait, then
read. The Blitzortung feed only begins buffering an area once that area is first
queried, so a cold first call returns `Total Strikes: 0` and
`SAFE (LIMITED DATA)` no matter what the sky is doing. Never conclude "no
convection anywhere" from a first-pass sweep, and never restart the process
between the warm-up and the read — the buffer lives in the process.

**Why:** the cold-start report is not an error and not malformed. It passes
[G28]'s shape assertion — `## 📊 Lightning Statistics` present, a real
`**Total Strikes:** 0` line, a coherent verdict — and it carries its own honest
explanation of why coverage is short. So a driver that correctly asserts shape
still records a false negative, and the sweep looks like a completed
observation rather than an un-run one. This is the same failure family as
[G10]'s vacuous-hash half and [G28], reached by a third route: a *legitimate*
result that answers a different question from the one asked.

**Verify:** spawn the built dist, call `get_lightning_activity` at four widely
separated points, and confirm every one reports coverage of roughly `0.2 of the
requested 60 minutes` and zero strikes — then wait four minutes in the same
process and re-read.

**Evidence:** 2026-08-25 (`3d85370`, issue-80 lightning band rounding T4) — six
seed points (Tampa, Kansas City, Darwin, Singapore, Lagos, Manaus) all returned
0 strikes at 0.2/60 minutes of coverage on first contact. One kept-alive process
that warmed all six and waited 240 s then found **436 strikes at Tampa**, nearest
112.8 km — live convection that the cold sweep had reported as a quiet sky.

**Status:** active. **Verify line re-run 2026-08-28** (lightning-degradation-honesty
T4, a plan whose whole subject is this render path): a fresh-process probe of
Seattle `47.6062,-122.3321` against the real broker returned
`**Total Strikes:** 0` at `**Monitoring Coverage:** 0.2 of 60 minutes` under
`🟢 SAFE (LIMITED DATA)` — the cold start, exactly as described. The trap is
intact and the figure is unchanged. Related: [G28] (assert the shape — necessary
here but not sufficient), [G10] (a clean-looking result from an un-run measurement). Also
related: the auto-memory note `live-verification-driver-hangs` — the driver holds
a persistent MQTT connection, so it needs an explicit `process.exit(0)` and two
must never run in parallel. Not lintable.
**Extended 2026-11-10** (lightning-reconnect-coverage T5, `.devdocs/archive/completed/qa-lightning-reconnect-coverage.md`):
a **reconnect** repro through a loopback TCP relay has three traps of its own. (1) Set
`BLITZORTUNG_MQTT_URL` to the relay, or the service connects straight to the broker and stopping
the relay proves nothing (0 SUBSCRIBE packets through it is the tell). (2) Use `timeWindow: 5`: a
60-minute window cannot show full coverage within one run, so the base never reproduces the defect.
(3) Pause a few seconds after stopping the relay before the outage query, or the query beats the
`close` event, takes the mid-query loss path ([G44]), and base opens no second client.
**Corrected 2026-12-24** (unused-code, plan review `codex-R2`): the old title said "always reports
zero strikes". A first call listens for up to 10 seconds before it reads the buffer
(`src/services/blitzortung.ts`), so it can report strikes, and a fixture broker gets 3. Compare two
builds on the fields both have, never on a zero. The rule stays: a zero there says nothing.
**Extended 2026-12-27** (lightning-silent-broker, v1.132.0): the same holds after hours. Only a recent
strike from any watched tile proves that the feed lives, so after 30 minutes without one a safe level reads
`UNKNOWN (NO RECENT DATA)`. (1) A test that wants a plain SAFE must first deliver a recent strike far away.
(2) Test freshness by the strike's own time **and** by its arrival on the monotonic clock: with the wall
clock alone an old strike turns fresh again after the clock is set back. (3) A summary with only
`lightning` in it still asks NOAA for alerts at a US point, because of the banner: stub that too.

---

## G31 — A new module under `src/` has no changelog bullet to hang off, so the architecture map is missed

**Trigger:** a task adds a file to `src/utils/`, `src/services/`, `src/config/`
or `src/server/` — especially a small pure helper introduced as an internal
refactor rather than as a user-visible feature — **or adds a directory under
`src/` that the map has no row for at all**.

**Rule:** adding a module is a **docs touch** on `docs/ARCHITECTURE.md`, and the
design plan's `## Docs impact` must say so. Two edits, not one: a line in that
file's `src/` architecture map (in `CLAUDE.md` until 2026-12-15), and a mention wherever `CLAUDE.md`'s conventions
section states the rule the module now enforces.

**Why:** the release docs walk is driven by the changelog's `### Added` /
`### Changed` bullets — "which page does this bullet touch?" A helper extracted
to hold an existing convention produces **no bullet of its own**; it is invisible
inside the bullet for the fix it enabled. So the per-bullet walk cannot reach it,
the per-page `<user-docs>` map does not list an architecture map as a page, and
`check-doc-versions.sh` checks versions, tool and test counts, the changelog top
entry and the `server.json` description length, but not the map. Nothing in the
gate or the release procedure fails. The map simply goes quietly stale, one
module at a time, and the file that new contributors and AI assistants read first
stops describing the tree.

**Verify:** `for f in src/utils/*.ts src/services/*.ts src/config/*.ts src/server/*.ts; do
grep -q "$(basename "$f")" docs/ARCHITECTURE.md || echo "MISSING FROM MAP: $f"; done`
Extend the glob whenever a new directory appears under `src/` — the loop can only
report a file in a directory it was told to look in.

**Evidence:** 2026-08-26 (v1.25.2 release, step 4b) — `src/utils/displayBanding.ts`
shipped on `feat/issue-80-lightning-band-rounding` with a design plan, an impl
plan with a dedicated docs task, a clean cross-vendor diff review (0 blockers,
0 majors) and a passing QA record, and **none of them** put it in `CLAUDE.md`'s
utils map. It was caught only by the release's structural pass, which asks what
the diff changed rather than what the changelog says. `CLAUDE.md:196` was in the
same position: it already stated "bands and categories are computed from the
rounded display value" and now had a shared helper enforcing it, with nothing
naming it.

**Status:** active; **widened 2026-09-09** (issue-95), which added a whole new
directory rather than a file in an existing one — `src/server/`. That is the worse
case for this entry, because the `Verify` loop is a fixed glob list and a directory
it does not name cannot produce a `MISSING FROM MAP` line: the check passes by not
looking. The glob now names `src/server/*.ts` and the Trigger says to extend it.
Also load-bearing for plans 2 and 3 of the band-rounding sequence, which consume
the same helper and may add their own. Now enforced by
`scripts/check-doc-versions.sh` (commit `bd0e9d3`, 2026-09-30) at two levels: a row
for every `src/` directory, and a name for every module in a directory not on the
script's `EXCLUDED_DIRS` list (`types`, `analytics`). The match is anchored on the
left, so a suffix (`a.ts` vs `jma.ts`) cannot pass. It reads only the fenced block that opens with `src/`, so
a mention in prose does not count as mapped, and it also requires a row for each
top-level `src/*.ts` (diff-review copilot-F1). The `Verify` loop stays as the
hand reproduction, and the entry stays active as the why.

---

## G32 — Mutating back to the old implementation does not prove a fixture discriminates the *rejected* ones

**Trigger:** a design plan that names two or more candidate implementations of a
computation and rejects all but one; a mutation check written to satisfy [G13].

**Rule:** mutate to **every** implementation the plan rejected, not only to the
one the code had before. A fixture is only as sharp as the alternatives it can
tell apart, and the plan has already written down which alternatives are
plausible enough to need telling apart — that list *is* the mutation set.

**Why:** cap-disclosure-accuracy rejected three ways to count the same number —
the display-capped slice (the bug), the whole country-level block (the fix), and
the feed-scoped service total. The two new fixtures were mutation-checked
against the first and both turned red, so the check read as done. Substituting
the third left all 2,572 tests green while rendering *"Area geometry for 4 alerts
… rather than matched to your point"* directly beneath *"3 active warnings
matched to your location"* — the failure the plan had predicted in writing, in
the opposite direction from the bug. The fixtures set `matched` empty, which
collapses two of the three expressions onto the third; the old fixtures had
collapsed a different pair the same way.

**Verify:** grep the design plan for `**Rejected:` and mutate to each one in
turn. Any that stays green is a fixture that is degenerate along that axis.

**Evidence:** 2026-08-26 (cap-disclosure-accuracy diff review, finding 1) —
closed by `0deb47b`, which adds a case carrying three matched-but-flagged
warnings beside one that lost geometry entirely, so the block-scoped count and
the feed-scoped total no longer render the same number.

**Two ways a mutation row can be green without the fixture being weak, both
found 2026-08-27** (`7a1e65d`, wildfire band-rounding T2), and both worth
recognising before "sharpening" a test that is already correct:

- **A rejected alternative may have been rejected on non-behavioural grounds,
  in which case no fixture can discriminate it.** The wildfire design rejected
  shifted raw thresholds (`dist < 5.05`) because they encode the render
  precision as a magic constant in six places that breaks silently if
  `toFixed(1)` ever changes — a *maintainability* argument. Measured, the
  shipped rule `displayValue(d,1) <= T` and that alternative differ at
  **exactly two doubles on the whole real line**, `5.05` and `50.05`, and at
  the third seam they do not differ at all because `(25.05).toFixed(1)` rounds
  up. A haversine-placed fixture cannot land on an exact double ([G36]), so the
  axis is unreachable through the handler. **Measure the divergence set and
  report it; do not manufacture a red.** The right output is a sentence saying
  which alternative is behaviourally indistinguishable and why.
- **Mutating to the pre-fix implementation cannot turn a "never worse than
  before" contract red** — that contract compares the new tier against the old
  rule reimplemented inline, so reproducing the old rule exactly makes it hold
  by *equality* everywhere. It is a tautology, not a gap. Expect such a
  mutation to be caught by the coherence and seam contracts instead, and write
  the prediction table that way.

**A third way, found 2026-08-27** (`432ade3`, river/marine band-rounding T2):
**an alternative can be indistinguishable at some seams and distinguishable at
others, so one green mutation row proves nothing about the rule.** The marine
design rejected shifting the threshold (`meters < t - 0.05`) rather than rounding
the value. At five of the seven tenths-aligned Douglas thresholds that mutation is
*mathematically identical* to the shipped rule, because `(0.05)`, `(0.45)`,
`(2.45)`, `(3.95)` and `(5.95)` all `toFixed(1)` **up**, landing the naive shift
exactly on the true rounding boundary. At the two whose half rounds **down** —
`(8.95).toFixed(1)` is `"8.9"`, `(13.95).toFixed(1)` is `"13.9"` — the rules
diverge, at exactly **one double each**. A mutation check run only at `0.5` would
have reported "no test catches this" and invited a fixture that cannot exist;
run only at `9.0` it would have reported full coverage. **Sweep every seam, report
the divergence set per seam, and put a row on each seam that has one.** The
corollary for plans: a `t - 0.06`-style "just below" row cannot catch this class
at all — where the divergence is a single double, only a fixture *on* that double
discriminates.

**A fourth way, found 2026-08-28** (`0ac76d0`, lightning-degradation-honesty T3):
**a mutation that deletes one half of a redundant guard goes red only where the
other half cannot cover.** `getLightningStrikes` classifies a mid-query outage on
`this.connectionLossGeneration !== generationAtSubscribe || !this.isConnected`.
Deleting *only* the generation comparison leaves `!this.isConnected`, which still
correctly catches a `close` with no reconnect — so the plain-close variant and the
no-close control both stay **green**, and only the close-then-reconnect variant
goes red. That is not a coverage gap: it is precisely the case the second half of
the guard exists for, and the design said so in writing. **A plan that demands a
mutation go red in "both variants" of a two-part guard has usually mis-specified
its own acceptance** — report which variant discriminates and why, rather than
manufacturing a red for the variant that is redundantly covered.

**The limit case of the fourth way, found 2026-11-23** (`c2d80f5`, `0ca76fe`,
saved-location-null-entry-bounds T3 and T6): **when the second half covers
everything, the red set is empty, and that is still not a coverage gap.** Two of
seventeen planned rows came back with zero red. Removing the alternate-name
scan's `isSavedLocationEntry` skip changed nothing, because the helper it then
calls (`readStoredMetadata`) opens with the same guard. Widening the
partial-update selector to admit a non-entry changed nothing, because the
refusal for exactly that case sits on the next line. The plan predicted a
`TypeError` for the first and a changed message for the second. **Prove the
rows have teeth with the compound mutation — remove both halves — and record
that red set** (scan skip plus helper guard: the `null`-before-the-match row and
the `null` miss row, both `TypeError`; selector plus refusal: all six
metadata-only rows). Do not delete the "redundant" half to make the row
killable until you have checked what else it does: the scan's guard also
narrows the type for the assignment below it. When a plan writes a mutation row
for a guard, grep the callee and the next statement for a second guard first.

**A fifth way, found 2026-09-01** (`f48eda3`, openmeteo-nullable-scalar-types T6):
**the discriminator can be the compiler, not the suite.** Removing the
`?? undefined` normalisation on `getSafetyAssessment`'s four arguments
(`marineConditionsHandler.ts:258-261`) leaves every marine test green, because
the callee already treats `null` and `undefined` alike (`marine.ts:294`) — the
coalesce exists so the call typechecks against a `number | undefined`
parameter, not to change what renders. `npm run build` is what goes red
(`TS2345`). A mutation table that reports only vitest rows would list it as
uncovered; the honest row says *green at runtime, red at `tsc`* and names the
layer.

**Status:** active, **extended 2026-08-27 (twice), 2026-08-28 and 2026-09-01**. **Re-run 2026-08-26** (`07661a9`,
issue-78-log-level-numeric T2), where the design named three parsers and
rejected two: the shipped bug turned 18/32 red, the issue's own
`isNaN(Number(…))`-guard proposal 9/32 (all on the fail-loud contract), and bare
`parseInt` exactly 4/32 — precisely the two traps (`"1.9"` accepted silently,
`"3wat"` resolving to ERROR) that the design cited as its reason for rejecting
it. Mutating only to the shipped bug would have looked complete while leaving
both rejected parsers undiscriminated. Sharper instance of [G13] — the
degeneracy is not in a *value* the fixture repeats but in a *set* the fixture
leaves empty.
**Extended 2026-11-10** (`d754d9e`, lightning-reconnect-coverage T2): a rejected alternative can be
**masked by a later-of composition**. "Re-stamp every geohash on `close`" survived the plan's C1,
because the close-time stamp is always earlier than the reconnect and `max(stamp, lastConnectAt)`
hides it. Only a close and a reconnect in the **same millisecond** tells them apart, and then only
through the bound label (`C1b`). When a fix combines two bounds, look for the tie.

---

## G33 — A live smoke test that asserts a security allowlist is asserting the publisher's behaviour, not ours

**Trigger:** an integration test that runs an allowlist, validator, or signature
check over entries fetched live from a third-party feed.

**Rule:** assert that rejections are **counted and disclosed**, not that there
are none. An allowlist exists precisely because upstream can publish something
outside it; a test that fails when it does converts correct defensive behaviour
into a red release gate.

**Verify:** point the assertion at the disclosure path — the entry lands in
`dropped`, `dropped` reaches `unavailableCount`, the render says "not an
all-clear" — and log the rejected URLs rather than failing on them.

**Evidence:** 2026-08-26 (cap-disclosure-accuracy diff review, finding 2) —
PAGASA began serving its four newest CAP documents from
`https://121.58.193.10/output/gfa/…` instead of `publicalert.pagasa.dost.gov.ph`.
`isAllowedFeedUrl` rejected them, `nationalCap.ts:493` counted them into
`unavailableCount`, and the user-facing output was correct and honest.
`tests/integration/national-cap-alerts.test.ts:136` went red on `main` and on
every open branch, blocking `/release` on a defect that was not ours and that the
code had already handled as designed.

**Status:** active. Closed by `bcda01c`, which asserts that the allowlist still
matches the feed at all, logs every rejection by host, and no longer fails on
which documents the publisher chooses to serve from where.

---

## G34 — Vitest replaces `globalThis.console`, so a `process.stderr.write` spy sees nothing

**Trigger:** a unit test asserting that something reaches **stderr** and not
**stdout** — the constraint every MCP server in this repo lives under, since
stdout is the protocol transport.

**Rule:** spy on the **`console` method identities** the source actually calls
(`console.error`, `console.warn`, `console.log`), never on
`process.stderr.write` / `process.stdout.write`. The stream spy is not merely
awkward here, it records **zero calls** and therefore proves nothing — and it
fails in the direction that reads as success, because a `not.toHaveBeenCalled()`
assertion on stdout passes vacuously. Where the claim really is about the
*stream*, make it against the **built dist** in a real child process with the
two streams captured separately; a unit test cannot make it at all.

**Why:** at worker startup Vitest swaps `globalThis.console` for its own
`Console` instance bound to internal `Writable` buffers that forward to the
reporter over RPC (`node_modules/vitest/dist/chunks/console.*.js`). The real
`process.stdout`/`process.stderr` are never touched, so a spy on them observes
nothing no matter what the code under test logs. What survives the swap is
Node's documented contract for the method names themselves —
`console.error`/`console.warn` go to stderr, `console.log` to stdout — which is
why the method identity is the faithful boundary to assert on.

**Verify:** in any test file, `vi.spyOn(process.stderr, 'write')` around a
`console.error('marker')` call, then read `.mock.calls.length`. It is `0`.

**Evidence:** 2026-08-26 (`07661a9`, issue-78-log-level-numeric T2) — the
implementation plan specified two contracts as `vi.spyOn(process.stderr,
'write')` / `vi.spyOn(process.stdout, 'write')`, one of them the
"never touches stdout" assertion. Neither could be written as specified. The
subagent reported it; the orchestrator re-ran the Verify line above
independently before accepting it and got `process.stderr.write calls=0
process.stdout.write calls=0`. Vitest **4.1.11**. The stream-level claim was
made instead against the built dist — a 19-value sweep of the logger module and
four child-process spawns of `dist/index.js`, stdout captured separately and
empty on every one.

**Status:** active, **version-stamped**. Re-run the Verify line after any Vitest
major upgrade and retire this entry if the swap stops happening. Related:
[G21] (the other way Vitest's module and global handling is not what the test
file appears to say), [G11] (the dist is where a rendering or stream claim is
actually checkable). Not lintable: only the test's author knows whether a
given assertion is about a stream or about a call.

**Timing (2026-10-18, remote-http-transport T6, `4915e3a`):** a `vi.spyOn(console, …)` made at
describe-collection time — in the `describe` body rather than a hook — records nothing, because
Vitest rebinds `console` after collection. Install the spies in `beforeAll`/`beforeEach`, still
ahead of the construction the test is about ([G123]).

---

## G35 — Release prose is a JavaScript replacement string, so a `$` in a changelog bullet rewrites the file

**Trigger:** any script that promotes author-written text into a file with
`String.prototype.replace(pattern, string)` — in this repo,
`scripts/update-docs-for-release.sh` promoting `## [Unreleased]` into the new
version section.

**Rule:** pass a **function** as the replacement (`() => text`), or escape every
`$` as `$$`. A function replacement inserts the string literally and has no
metacharacters at all, which is the only form that is safe against text nobody
audited for `$`. The same hazard has a `sed` half — `/`, `&`, `\` in a `sed`
replacement — which the same script already guards with `SUMMARY_SED`; the JS
half was missed because the syntax looks like plain interpolation.

**Why:** in a string replacement JS interprets `$$`, `` $` ``, `$'`, `$&` and
`$1`-`$9`. `` $` `` means *everything in the subject string before the match* and
`$'` means *everything after it*, so a single stray `` $` `` duplicates an
arbitrarily large slab of the file into the middle of the inserted text. Nothing
throws, the write succeeds, and `scripts/check-doc-versions.sh` passes over the
result — it checks version strings, tool counts and the link-reference block,
none of which the corruption touches.

**Verify:**

```
node -e "console.log('AB'.replace(/B/, 'x\$\`y'))"
```

Prints `AxAy`, not `AxB\`y`.

**Evidence:** 2026-08-26, v1.25.4 prep. The `LOG_LEVEL` bullet contained *"the
numeric form matches `^[0-3]$` rather than going through `parseInt`"*. The `$`
was followed by a backtick, so the seven-line CHANGELOG header was spliced in
after `^[0-3]`, and the remainder of the bullet was pushed below a second copy
of the file's preamble. `check-doc-versions.sh` reported *"All documentation
checks passed"* on the corrupted file. Caught by reading the promoted section,
which is exactly what [G11] says to do. Fixed in the same release by switching
line 94 to a function replacement.

**Status:** active. Related: [G11] (read the real output, do not trust the
green check), [G16] (the other way this same script has silently produced a
plausible-looking wrong result). Lintable in principle — a grep for
`\.replace(` with a template-literal second argument would find it — but there
are three call sites in one script and two of them use `$1` deliberately.

---

## G36 — A seam row written from decimal intuition is wrong on binary halves

**Trigger:** writing an expected tier/band for a value that sits on an exact
half at the render precision (`x.x5` at `toFixed(1)`, `x.5` at `toFixed(0)`),
in a test, an acceptance line, or a changelog claim.

**Rule:** derive the expected display by running `(v).toFixed(n)` in node
before writing the row, and never place a seam fixture on an exact half —
offset it by at least 0.001 at one decimal. Prefer rows like `5.049` /
`5.051` to `5.05`.

**Why:** `toFixed` rounds the *stored* double, and adjacent decimal halves
sit on different sides of their binary representation: `(5.05).toFixed(1)`
and `(50.05).toFixed(1)` round down (`"5.0"`, `"50.0"`) while
`(25.05).toFixed(1)` rounds up (`"25.1"`). A fixture placed by haversine adds
a small floating-point residue on top, so an exact-half row is green or red by
accident. The rows read as obviously correct, and a builder who trusts them
will "fix" the code rather than the row — which here means banding on the raw
value again, reintroducing the defect the plan exists to remove.

**Broadened 2026-08-27** (`cd0f317`, wildfire band-rounding T3) — **the same trap
bites the *measurement*, not just the test table.** A sweep that reports "N cases
become more cautious" has to decide whether the exact half is inside the window,
and **how you index the sweep decides it for you**: `10010/200` is the *same*
double as the literal `50.05` (`toFixed(1)` → `"50.0"`, so it is in), while
`10010*0.005` is a *different* double, `50.050000000000004` (`toFixed(1)` →
`"50.1"`, so it is out). Two sweeps of the same nominal range and step therefore
publish different counts, and the number goes into a changelog. Index a seam
sweep by division (`i/N`), never by repeated or scaled multiplication, and say
which you used beside the count.

**Verify:** `node -e 'for (const v of [5.05,25.05,50.05]) console.log(v.toFixed(1))'`
prints `5.0 25.1 50.0`; and
`node -e 'console.log((10010/200).toFixed(1), (10010*0.005).toFixed(1))'`
prints `50.0 50.1` — same nominal value, opposite side of the seam.

**Evidence:** 2026-08-26 — wildfire band-rounding plan review, raised
independently as R1 by **both** the Claude and Codex legs. The impl plan
asserted `(5.05).toFixed(1)` is `"5.1"` and wrote `5.05 → HIGH` and
`50.05 → AWARENESS` as "unchanged" seam rows; both are the opposite tier under
the plan's own rule, so T2 would have gone red against a correct T1. The
answer was already in the tree: `tests/unit/displayBanding.test.ts:10` pinned
`displayValue(50.05, 1) === 50` when the lightning plan shipped the helper,
and its test title already said *"floating-point storage of .05 differs by
value"*.

**Extended 2026-08-27** (`9d8ffb8`, issue-82 display-band-coherence T1) — **which
*side* of a threshold rounding moves a value onto is the half that gets narrated
backwards.** The plan wrote that its AQI seam was `x.5..x.99` "above an integer
threshold", and built a fixture on `50.51` expecting `Good` before the fix. It is
the opposite: on a `<=` ladder, `x.5..x.99` rounds **up** and keeps its rung,
while `x.01..x.49` rounds **down onto** the threshold and changes rung. So
`50.51 → 51` is `Moderate` on both sides (a control, not a seam) and `50.49 → 50`
is the row that moves; likewise `150.4 → 150` and `60.4 → 60`. The stated
expectation was unreachable — no raw value banded `Good` can round to `51` — and
would have sent a builder hunting a defect in correct code. **Write the seam row
by asking which raw values round *to* the threshold, not which sit near it**, and
keep both a moving row and a non-moving control so the direction is visible
([G13]).

**Status:** active, **broadened 2026-08-27** (measurement half), **extended
2026-08-27** (threshold-side half). **Verify line re-run 2026-09-01** (marine-sea-state-taxonomy curation): `5.0 25.1 50.0` and `50.0 50.1`, unchanged; the same run found the plan's "for every threshold" seam contract unsatisfiable at the one two-decimal threshold (1.25 — no one-decimal display lands on it), which the v1.25.6 lock already records as its non-moving control. Was immediately
load-bearing — plans 3 and 4 of the
band-rounding sequence both wrote seam tables next (river/marine thresholds at
0.1/0.5/1.25/2.5/4.0/6.0/9.0/14.0 m, and the non-safety sites of
[#82](https://github.com/weather-mcp/weather-mcp/issues/82)), and the marine
set is tenths-aligned, which is exactly where this bites. Related: [G13] (a
fixture that cannot discriminate proves nothing), [G29] (correcting a
published band table), [G32] (mutate to every rejected implementation).
`tests/unit/displayBanding.test.ts` is the authoritative lock for any seam
expectation that goes through `displayValue`. Partly lintable — a grep for
`\.[0-9]*5\b` inside a seam table would find candidates, but only a human can
tell a seam row from an ordinary fixture.

---

## G37 — A driver that constructs any service never exits, and the agent running it looks dead rather than blocked

**Trigger:** writing a throwaway driver that imports a handler or service — the
live-verification step of `/run-plan`, an adversarial probe in a `--diff`
review, any scratch script under `.claude/scratch/`.

**Rule:** end every such driver with an explicit `process.exit(0)`, and run
them strictly one at a time. When a review leg or a driver goes quiet,
diagnose by **CPU and process tree**, never by log silence: compare
`/proc/<pid>/stat` jiffies over a few seconds, read `wchan`, and run
`pgrep -a -P <pid>`. If the children are stranded drivers, kill **them**, not
the chain — the CLI then flushes and exits 0 with its work intact.

**Why:** until v1.33.5, every service constructor called `new Cache(...)`, which
armed a ref'd 5-minute `setInterval` at `src/utils/cache.ts:42`, and
`src/analytics/collector.ts`'s flush timer (the `.unref()` in `startFlushTimer`) was the only unref'd timer in the
tree. One constructed service therefore held Node's event loop open forever: the
script body ran, printed, and the process stayed. Nothing in the output said
"hung".

**Since `stdio-eof-shutdown` (`2c4cc31`, 2026-09-27)** the cache interval and
both `BlitzortungService` housekeeping intervals are `unref()`'d, so a driver
that only constructs services now exits on its own. It still does **not** exit
while it holds a socket — a Blitzortung MQTT connection (auto-reconnecting), an
in-flight upstream request — and a driver that opens one still hangs exactly as
described. So the rule stands as hygiene: `process.exit(0)` in every driver,
one at a time.

The second half is what makes this expensive. A vendor CLI invoked
non-interactively (`agy -p`, and the other `--print`-style modes) **buffers its
entire response until it exits**, so a leg that has already finished the review
and written the document is indistinguishable from one that died — zero bytes
of log either way. The CLI is not thinking; it is blocked reaping child shells
that will never return. Waiting it out costs the full per-leg timeout and
produces no document.

**Verify:** with `dist/` built, a two-line driver that constructs one service
and nothing else prints its line and then hangs —

```
node -e 'import("./dist/services/nifc.js").then(m=>{new (Object.values(m).find(v=>typeof v==="function"))();console.log("body finished")})'
```

exited 124 under `timeout 10` before `2c4cc31`. **Re-run 2026-09-27 against
`feat/stdio-eof-shutdown` @ `4846e9e`'s dist: exit 0** — the body finishes and
the loop drains. To reproduce the hang now, the driver must open a socket (for
example `blitzortungService.prewarmLocation(...)` against a reachable broker).

**Evidence:** 2026-08-27, `post-run-pipeline.sh` on `feat/wildfire-band-rounding`
— the Antigravity/Gemini diff-review leg appeared dead for 16 minutes: `agy`
parked in `futex_do_wait` with 4 s of CPU across 19 minutes of wall clock,
`gemini.log` at 0 bytes, no new files in the worktree. It had written nine
`scratch-adversarial-N.ts` probes importing `./src/handlers/wildfireHandler.js`,
**none** with `process.exit(0)`, stranding 22 `npm`/`tsx`/`esbuild` processes.
The review was **already complete** — the review document's mtime was 00:27 and
the stall ran to 00:43. Killing only the probe trees released the CLI, which
exited 0 with the review intact; the leg reported 0 blockers / 0 majors and a
mutation pass turning 18 tests red. Aborting instead would have spent a second
vendor call to redo finished work.

One trap inside the fix: `pkill -f '<driver-name>'` matches the cmdline of the
shell running it, so the kill takes out its own tool call (exit 144) — collect
PIDs with `ps -eo pid,cmd | grep -v grep` first, or split the literal.

**Status:** active. This is the entry the trap deserved: it existed only as a
cross-reference on [G10]'s Status line ("the auto-memory note
`live-verification-driver-hangs`"), with no trigger of its own, which is why a
review agent that read `GOTCHAS.md` as instructed still wrote nine
non-exiting drivers. Related: [G10] (byte-identity runs, where parallel drivers
first self-inflicted what looked like NOAA rate limiting), [G11] (read the
rendered output — which is what these drivers exist to produce). Lintable: a
scratch driver that imports from `src/` or `dist/` and contains no
`process.exit(` is a mechanical grep.

---

**Broadened 2026-11-28** (`8f146c8`, wbgt-sun-qualifier T3) — the inverse case: a
**child that died at once looks like a server that hangs.** A live driver spawned
`node dist/index.js` with a temp `cwd` (per [G173]) and `stdio: [..., 'ignore']`
for stderr. The relative script path resolved against the temp directory, so
every child exited with `Cannot find module` before it read a byte. The parent
waited out its 90 s timeout on each of twelve probes, which read as slow
upstreams. **Rule addition:** spawn with an absolute path (`path.resolve`), and
watch the child's `exit` event so the driver fails at once with the code. Inherit
stderr on the first run of any new driver.

## G38 — `FORCE_COLOR` makes `check-doc-versions.sh` fail a check that is actually passing

**Trigger:** running `./scripts/check-doc-versions.sh` from inside an agent
harness, a CI job, or any environment that exports `FORCE_COLOR` — i.e. every
`/run-plan` and `/release` driven by Claude Code.

**Rule:** invoke it as `env -u FORCE_COLOR ./scripts/check-doc-versions.sh`.
If it reports `❌ server.json description length: <N> (registry limit is 100)`
for an `N` that is plainly ≤ 100, that is this bug and **not** a real registry
violation. **Do not shorten `server.json`'s description to make it pass** — that
edits a published registry field to satisfy a broken comparison.

**Why:** the check reads the length with
`DESC_LEN=$(node -p "require('./server.json').description.length")`
(`scripts/check-doc-versions.sh:119`). `node -p` inspects its result, and under
`FORCE_COLOR` it wraps the number in ANSI colour codes, so `DESC_LEN` becomes
`\033[33m98\033[39m` rather than `98`. Bash's `[ "$DESC_LEN" -le 100 ]` then
fails on a non-integer, control falls through to the `else` branch, and the
script prints a confident ❌ and increments `ERRORS` — so it exits non-zero and
the conditional gate addition can never pass in that environment. Nothing in the
message hints that the value was never compared. The failure direction is safe
(it cries wolf rather than passing a real violation), but it is indistinguishable
from a genuine one, and the obvious "fix" damages a published field.

**Verify:** `node -p "require('./server.json').description.length" | cat -A`
prints `^[[33m98^[[39m$` with `FORCE_COLOR` set and `98$` without it; the script
then reports ❌ and ✅ respectively over an unchanged `server.json`.

**Evidence:** 2026-08-27 (`432ade3`, river/marine band-rounding T2) — the T2
subagent reported the ❌ as "a pre-existing script bug with ANSI codes leaking
into an integer comparison", which was right about the mechanism. `server.json`
was byte-identical to `main` and untouched by that plan, and `main` reports the
same ❌ from the same harness, so nothing about the branch caused it.

**A second, harmless colour artifact in the same script, recorded so it is not
chased as corruption (2026-09-11, issue-88 site half T6):** the script's own
summary lines print their escapes **literally** — `❌ \033[0;31mFound 3
documentation inconsistencies\033[0m` — because it uses bare `echo`, which in
`bash` does not interpret `\033` without `-e`, and the file contains no
`echo -e`. This is **pre-existing and identical on `main`** (verified
byte-for-byte on both sides, and the base worktree's release dry run printed the
same), it is unrelated to the `FORCE_COLOR` bug above, and it changes no exit
code. Do not "fix" it as part of unrelated work.

**Status:** active. **Empty is still set (2026-11-27, native-transport-connect-timeout T3):** `FORCE_COLOR= ./scripts/check-doc-versions.sh` (an empty assignment) still coloured the description length and printed the false `❌` for `98`; only `env -u FORCE_COLOR` clears it. **Verify line re-run 2026-09-03** (jma-service-residuals T4) — this time against the bug rather than around it: `FORCE_COLOR=1 ./scripts/check-doc-versions.sh` printed `❌ server.json description length: \033[0;31m[33m98[39m\033[0m (registry limit is 100)` and exited 1, while `env -u FORCE_COLOR` over the same unchanged `server.json` passed. The trap is intact, the mechanism is exactly as described, and `server.json` still must not be edited to satisfy it. **Not re-tested 2026-08-28** (openmeteo-nullable-series-types
T6): the run invoked the script as `env -u FORCE_COLOR` throughout and it reported
`server.json description length: 98 (≤ 100)` correctly. That is the workaround
working, **not** evidence the underlying bug is gone — do not read a clean run
under `env -u` as a reason to retire this entry. Lintable, and the better fix is
in the script rather than in every caller: `node -p` on a bare value should be
`node -e 'process.stdout.write(String(...))'`, or the result piped through
`tr -dc '0-9'`. Until then the `env -u` invocation is
the workaround. Related: [G12] (the same script's silent *under*-validation — this
entry is its mirror, a loud over-validation), [G9] and [G14] (release tooling that
runs more than it appears to).

## G39 — `publish.yml` still warns after a publish that succeeded, because npm's processing can outlast even a widened verify window

**Trigger:** pushing a `vX.Y.Z` tag. The **Publish to npm** step and the overall
run are both **green**, and the **Verify publication** step carries a yellow
warning annotation beginning `vX.Y.Z was accepted by npm but is not retrievable
yet after 40 probes over 600s` — the same text, without the `::warning::` prefix,
is also written to the run summary (`$GITHUB_STEP_SUMMARY`), which is where you
are more likely to see it.

**Rule:** the warning already says what happened — published, not yet visible.
**Never re-run the workflow and never `npm publish` by hand on this signal** —
the version already exists, so a republish can only fail or, worse, ship a
version nobody asked for. Confirm at the registry directly:
`curl -s https://registry.npmjs.org/@dangahagan/weather-mcp | jq '.["dist-tags"].latest'`.

**Why:** `npm publish` returns as soon as the registry accepts the tarball, and
says so itself: `Your package is being processed and may take a few minutes to
become available.` The old 150 s poll (10 attempts at 15 s) was never related to
that delay by anything but luck.

**Evidence:** three occurrences, all pre-fix (before `79ea177`) and each on a run
whose `Publish to npm` step itself succeeded.

2026-08-27, v1.25.6 (run `33110039433`). npm's own `.time["1.25.6"]` is
`2026-08-27T19:51:10.607Z`; `latest` moved to 1.25.6 and the provenance
statement was in the sigstore log (`logIndex=2618799930`) the whole time. The
release was complete and correct while the workflow displayed a failure — which
is the dangerous half: a red publish run reads as "not shipped" to anyone
glancing at the Actions tab, and a later release cut on that misreading would be
the real damage.

**Second occurrence:** 2026-08-29, v1.25.11 (run `33235201174`). Same shape,
wider margin: the publish step ended `+ @dangahagan/weather-mcp@1.25.11` at
`05:03:47Z` with provenance in the sigstore log (`logIndex=2633268167`), the
verifier gave up at `06:20Z`, and `latest` moved to 1.25.11 roughly **five
minutes** after the publish — twice the old verifier's whole budget.

**Third occurrence:** 2026-08-29, v1.25.12 (run `33270536961`), the sharpest
case: the verifier gave up at `19:22:52Z` and the registry recorded the version
at `19:22:57.235Z` — five seconds later.

Across the ten releases v1.25.4–v1.25.13 the observed publish-to-visible lag is
`0, 0, 75, 75, 76, 77, 96, 158, 189, 250` seconds — a tight cluster near 76 s
with a heavy tail. That is **bimodal, not a rising trend**: an earlier reading
of these same three occurrences as "two in three days, so the lag is growing" is
wrong, and a budget built on a slope would have kept missing the tail. The right
budget clears the tail, not a trajectory.

**Verify:** on the next release, `gh run view <id> --json conclusion` reads
`success` while the run still carries a warning annotation, and the
`Verify publication` job step is itself green. Compare
`npm view @dangahagan/weather-mcp --json | jq -r '.time["X.Y.Z"]'` against that
step's `completed_at` to get the release's lag and place it in the distribution
above. **A red `Verify publication` after `79ea177` is a different bug** — the
step can now only fail on a fault in its own script — so do not read it as this
entry.

**Status:** fixed in `79ea177` (T1, [weather-mcp#90](https://github.com/weather-mcp/weather-mcp/issues/90)).
The poll is now 40 attempts at 15 s (last probe ~597 s, 2.4× the 250 s worst
observed lag), the trailing sleep is skipped, and exhaustion now emits
`::warning::` and **exits 0** instead of `::error::` + `exit 1` — a slow-to-
propagate publish reads as a yellow annotation on a green run, not a red one.
Related: [G9] and [G14] (release tooling that runs more than it appears to),
[G38] (the sibling case — a release check that reports a confident failure it
never actually measured).


**Extended 2026-11-11 (`plan-alert-territory-trim-cancel` T1):** `FORCE_COLOR=` with an **empty** value is not
unset. `node -p` still colours its output, so the same false `server.json description length` ❌ appears. In that
run the script also printed none of the 8 test-count failures it reported a minute later under `env -u FORCE_COLOR`,
on the same tree. So the empty form can hide a real failure as well as fake one. Use `env -u`, never `FORCE_COLOR=`.
---

## G40 — A plan's claim that no test covers something is a grep, and a fixed function's twin has a twin test

**Trigger:** a plan that states a path has no test, or that exactly one existing
test must change — especially when the same change closes a defect in **two
sibling functions** and the plan names a test for only one of them. This is
load-bearing whenever a project treats "an existing test's expectations would
have to change" as a risk floor.

**Rule:** re-derive the absence by grepping for the **symbol and the `it()`
title**, once per function the diff touches — not once per file, and never from
the plan's own prose. Where a fix has a twin, search for the twin's test with
the *same* pattern that found the first one. If the first test's title names the
defect ("fall through to else"), grep that title: a sibling defect written by the
same hand usually carries the same words.

**Why:** the absence claim decides scope. Here the plan and its triage brief both
recorded that `getGrasslandFireDangerCategory` had **no** fall-through test, so
the task was scoped to rewrite one `it` for `getHainesCategory` and *add* a
grassland sibling. The grassland test existed — in the same file, in a parallel
`Edge cases` block, under a byte-identical title
(`it('should handle decimal values (fall through to else)')`), pinning
`1.5/2.5/3.5 → Very High` with a comment naming the strict-equality defect. It
could not survive the fix, so the authorized risk-floor trip doubled from three
assertions to six, discovered mid-run rather than at planning. The remedy was
correct and cheap — a sibling defect's test is a necessary consequence of fixing
the sibling, not new scope — but it was a scope change the human had approved at
a different size.

Note what did *not* catch it: the design plan grepped `tests/unit/` for the
visibility descriptor strings and correctly reported zero hits, so the discipline
was present and applied to one claim and not the other. A citation table that
verifies "this test exists and says X" ([G12]'s lesson about enumerations being
incomplete rather than stale) will happily confirm every row it lists while the
missing row is the one that matters.

**Verify:** for any function whose ladder or branch structure a diff changes,
`grep -rn "<functionName>" tests/` and read every `it()` title in the blocks that
returns. Then `grep -rn "<the first test's it() title>" tests/` — more than one
hit means more than one lock.

**Evidence:** 2026-08-27 (`effa87b`, issue-82 display-band-coherence T2) — raised
by the executing subagent as a Surprise after its first full-suite run went red
on a test the task had told it did not exist. Confirmed by reading the file: two
`it` blocks, identical titles, identical defect-naming comments, one per ladder.

**The grep that proved the claim can stop proving it, because of your own work**
(2026-09-09, `dfde51a`, issue-88-tool-count-source). The design asserted that no
test said anything about the two release shell scripts, evidenced by
`grep -rln 'check-doc-versions\|update-docs-for-release' tests/` returning
nothing. It returned nothing on the base and returns the plan's **own new test
file** afterwards — whose header comment names both scripts while asserting
nothing about either. The substantive claim survived; the evidence for it did
not. Re-run such a grep *before* writing the file, record the base result, and
expect the post-run result to differ by exactly your own additions — otherwise a
later reader re-runs it, sees a hit, and cannot tell a documentation comment from
a real assertion without opening the file.

**Extended 2026-11-09** (`a583fcd`, vacuous-unit-tests T4) — **a "nothing in `src/` does this" claim must grep all of `src/`, not the layer the test's title names.** The plan ruled two "should throw on `west >= east`" tests rule 3, on the grounds that nothing throws there. It cited `grep -rn "west >= east\|south >= north" src/` as returning nothing. Run, that grep found the guard in four service methods (`noaa.ts:756`, `:851`, `nifc.ts:76`, `firms.ts:128`). The river handler never throws, but the service it calls does, and no test covered it. The deletion became a rule-2 replacement. Run the grep you cite and paste its output; do not write its expected result.

**Extended 2026-12-11** (`be39c949`, national-cap-thailand T1) — **a test that loops over a registry can still pin its size.** The plan listed `national-cap-index-error-publisher.test.ts` as "loops over the shipped map, must pass unedited". The loop was fine, but the same file asserts `toHaveLength(9)`. The plan review found it (`codex-R1`). When you add a registry row, grep `tests/` for the old count as a number and as a word, beside every use of the registry.

**Status:** active. **Re-confirmed 2026-09-01** (`f48eda3`,
openmeteo-nullable-scalar-types T6): the executing subagent pinned
`wind_wave_peak_period` and missed its `swell_wave_peak_period` twin twenty
lines below — both cited together in the task's own live-observation note — and
found it only because the twin's mutation stayed green during the step-6 check.
The twin was caught by mutation rather than by a red suite this time; the grep
the Rule names (`grep -n peak_period src/handlers/marineConditionsHandler.ts`)
would have found it before a line of test was written. Partly lintable — "two `it()` blocks with the same title in
one file" is a mechanical grep, and so is "a plan asserts absence for symbol X
while `tests/` mentions X". Related: [G12] (an enumeration can be incomplete as
easily as stale), [G13] (a test that pins the defect by name is not coverage),
[G32] (the rejected-alternative set is also something a plan enumerates and can
under-enumerate).

---

## G41 — A plan's mechanical acceptance check can be vacuous or spurious, so test the check before obeying it

**Trigger:** a plan hands you a mechanical criterion meant to prove a property
of your own *uncommitted* work — a grep that must return a count, a `git diff`
invocation that must list exactly one file.

**Rule:** before trusting a pass, run the check against a state you know should
fail it; before "fixing" code to satisfy a failure, check whether the criterion
itself is wrong. **Never delete correct code or a correct comment to make a
mechanical check pass** — report the discrepancy instead and let the plan carry
the note.

**Why:** the two failure directions cost different things and both are quiet.

- **Vacuous pass — the dangerous one.** `git diff --stat main...HEAD -- tests/`
  compares two *commits*. An untracked file is not in either, so for a task whose
  whole deliverable is a **new** file the command returns empty output before the
  commit — byte-identical to what it returns when the work was never done. Used
  as an F12 lock check ("the pre-existing test files are unedited: this lists
  only the new file"), it reads as green while proving nothing at all. What
  actually checks it is `git status --short tests/` plus a per-file
  `git diff --quiet tests/unit/<lock>.test.ts`.
- **Spurious fail.** A grep asserting a retired expression is gone will match the
  plan's *own prescribed comment* quoting that expression to explain what
  changed. This repo's plans routinely dictate both — the comment is good
  practice and the grep is good practice, and together they contradict. The
  builder's temptation is to delete the comment.

**The vacuous-pass case recurred verbatim, 2026-09-18** (nws-alert-jurisdiction
T1/T2) — on a plan that **cites this entry in both tasks** and rewrote two other
acceptance checks because of it. Both tasks' F12 locks were written as
`git diff main...HEAD -U0 -- <testfile> | grep -c '^-[^-]'` → `0`, run *before*
the commit, where it compares two commits and reports `0` for a file the working
tree has not yet contributed. The real pre-commit form is the working-tree
`git diff -U0 -- <testfile>`; both forms were run, and the committed form re-run
after each commit. An entry being cited is not the same as an entry being applied,
which is the argument for testing the check rather than trusting the citation.

**A third direction, found 2026-08-28** (`01595d9`/`a729a2d`,
lightning-degradation-honesty T2/T4): **a criterion no correct work can satisfy.**
Distinct from a spurious fail on one wrong expression — these are impossible by
construction, and both invite editing correct work to satisfy them.

- **A diff filter that forgets the syntax the edit requires.** T2's check was
  `git diff tests/ | grep '^[+-]' | grep -v getFeedFailure` returning only the
  `+++/---` headers, to prove the four mock literals gained nothing but the stub.
  Adding a member to an object literal requires a **trailing comma** on the line
  above it, so every one of the four files shows a
  `-getCoverageStart: vi.fn()` / `+getCoverageStart: vi.fn(),` pair. The check can
  never be empty. Syntax is not an assertion; the [F12] footprint held.
- **A hygiene grep that cannot tell our leak from upstream's own text.** T4
  required zero `mqtt://` and `127.0.0.1` hits in the outputs *and the stderr
  log*. The rendered reports were clean, but stderr carried 12 hits — and the
  **base commit carried exactly the same 12** under the identical probe, from two
  pre-existing lines the change never touched: the deliberate
  `SECURITY: Using plaintext MQTT connection` warn that logs the broker at
  connect, and `logger.error(msg, error)` passing the upstream `Error` through,
  whose own `.message` is `connect ECONNREFUSED 127.0.0.1:1`. **Write a hygiene
  criterion as a diff against the base, or scope it to the fields the change
  adds** — "zero hits anywhere" is only satisfiable when nothing upstream ever
  names the host, which for a transport error is never.

**A fourth direction, found 2026-09-08** (`b4e4823`, tools-list-slimming T5):
**a prescribed mutation too small to trip the check it is meant to redden.** T5's
acceptance said to demonstrate the byte budget red by "lowering one constant by
1". The constant is the measured payload *rounded up to the next 1,000*, so it
carries up to 999 bytes of deliberate headroom — 21, as it happened. A `-1` edit
stays green, and a builder who performs it and reports "confirmed red" has
rubber-stamped a lock nobody demonstrated. The mutation's magnitude has to be
derived from the *measured* value, not from the threshold: one byte below what
was actually measured. Read as an instance of the rule above — the criterion was
wrong, not the code — and the right move is to say so and use the smallest
mutation that genuinely reddens, which is what happened.

**Verify:** with an uncommitted new file under `tests/`, run
`git diff --stat main...HEAD -- tests/` and confirm it prints nothing, then
`git status --short tests/` and confirm the file is listed as `??`. The first
command is the one plans keep reaching for.

**Evidence:** 2026-08-28, issue-83 absent-strike-distance. The plan's T2
acceptance read *"`git diff --stat main...HEAD -- tests/` lists only it"*, which
the subagent correctly reported as unsatisfiable-as-written and worked around
with per-file `git diff --quiet` (all four locks CLEAN). The same plan's T1
acceptance required
`grep -c 'distance || 0\|distance || \|\.distance?\.toFixed'` to return `0`,
while its own prescribed comment for that edit reads *"`s.distance || 0` added 0
for a distance-less strike"* — so the grep returned `1` on a correct
implementation (`76c98a4`). Zero *code* sites remained; the same grep minus
comment lines returned `0`.

**A fourth direction, found 2026-08-28** (`dc4b8be`, openmeteo-nullable-series-types
T5): **a sibling task silently disarms a later task's grep.** The check was valid
when the plan was written and still valid when the task ran — what changed is the
text it greps for. T5's acceptance was
`grep -rn "declared types say number\[\]\|trusting the declared" src/` returning
nothing, to prove three stale comments had been rewritten. T1 had earlier moved
one of those comments above a new `import` and **reflowed it**, putting a line
break between `trusting` and `the declared` — so the pattern no longer matched
that file at all, and the grep would have reported clean while the stale comment
stood. Caught by grepping the **construct** the comment is about
(`declared \`number\[\]\``) rather than the plan's literal prose.

The general rule: **an acceptance grep keyed to a prose phrase is fragile against
reflow, and any earlier task that touches the same comment can break it.** Key
acceptance greps to code constructs, or to a phrase short enough to survive
rewrapping, and re-run the check against a state you know should fail it — here,
the un-rewritten comment.

**A fifth direction, found 2026-09-01** (`41475af`, marine-sea-state-taxonomy
T3): **a line-granular diff filter is vacuous when the line carries both the
literal the edit is allowed to change and the literal it must not.** The
check was `git diff -U0 … | grep '^[-+]' | … | grep -vE "'[A-Za-z() ]+'"`
printing nothing, to prove a rename touched only quoted rung names. Every
`SEAM_ROWS` line is `[<number>, '<name>']`, so a mutated number beside an
*unchanged* name is dropped by the last `grep -v` and the filter stays empty —
the T3 subagent proved it by editing `0.06` → `0.07` next to `'Calm (glassy)'`
and watching the check pass. The check that works strips every `'…'` to a
placeholder on both sides and diffs the remainder whole; only comment lines
should differ. Write "only X changed" filters per token, not per line, when
the file puts X on the same line as the things that must not change.

**A sixth direction, found 2026-09-01** (`824dc02`, openmeteo-nullable-scalar-types
T5): **a discriminating control can be un-failable because a different layer
already admits the value.** The plan asked for the two pollen test files to be
typechecked once with the type file *un*-widened, and to read the 14 `TS2322`
errors from the bare-`null` fixtures before trusting the clean run. It reads 0
both ways. The command is real — a scratch file with `const x: number = null`
fails it — but both fixture builders take
`pollen: Record<string, number | null | undefined>`, so a bare `null` had
compiled under the narrow declaration all along and the 14
`null as unknown as number` casts were dead code. The plan's "re-run against a
state you know should fail" instruction was right; what it could not know was
that the failing state did not exist. **When a control comes back green, first
prove the check can fail at all with a planted defect, then look for the other
layer that admits the value** — here a builder parameter widened by an earlier
plan.

**Three instances in one run, 2026-09-03** (critical-alert-banner), all in acceptance lines a
`sonnet` task would have obeyed literally:

1. **A grep that its own prohibition trips.** T8's check was
   `grep -rniE 'check(s|ing)? for alerts|monitors alerts' docs/TOOLS.md README.md CLAUDE.md`
   returns no hit. It returned one — on the new `CLAUDE.md` conventions bullet that **forbids**
   the phrase by quoting it. A negative-wording check cannot tell a violation from a rule against
   it, and the more carefully you document a prohibition the more certainly you trip it.
2. **A grep that a docblock trips.** T3's F5 check was
   `grep -n 'generateKey\|CacheConfig.ttl' src/handlers/criticalAlertBanner.ts` returns nothing.
   It hit a comment naming the *existing* key the module deliberately reuses — the opposite of
   introducing one. Resolved by rewording the comment rather than by waiving the check, because a
   mechanical acceptance line that fails on a correct build is a trap for whoever re-runs it.
3. **Two acceptance lines in the same task that cannot both hold.** T8 required
   `./scripts/check-doc-versions.sh` passes **and** forbade hand-editing the test count. The
   script's only three failures *were* the test-count sites (3132 → 3226), which
   `update-docs-for-release.sh` owns at `/release`. Every branch that adds a test fails that
   check until release. The honest resolution is to report which sub-checks pass — tool counts,
   description length, README links, the CHANGELOG link block — rather than to satisfy the
   literal line by breaking [G12].

**A second shape, 2026-09-09** (`dfde51a`, issue-88-tool-count-source T8): a
**spurious** acceptance check — one that fails on correct code. The plan's
"Done when" required `grep -rn "as const" scripts/` to return nothing, on the
reasoning that all three consumers had been counting a `name: '…' as const`
spelling and none should any more. That is unsatisfiable by construction: the
module doing the consolidating has to *quote the token it replaced*, both in the
comment explaining what it replaced and in the regex that matches the block
terminator `] as const;` in `src/config/tools.ts`. The check came back `3`, and
all three hits were in the new module. **The generalisation: an acceptance grep
that bans a token repo-wide will fail the moment the consolidating module must
name that token.** Scope the ban to everything *except* the new module
(`--exclude`), or state the invariant the ban was standing in for — here, "no
consumer re-derives from the `src/index.ts` spelling", which measured 0 outside
the module and was the thing actually wanted. Vacuous checks pass when they
should fail; spurious ones fail when they should pass, and the second kind wastes
a run arguing with correct code.

**Spurious, the lock-names-the-ban shape (2026-09-25, service-status-probe-outcomes T5).** A
"no retired phrase anywhere" grep over the repo also matches the lock that forbids those
phrases: T4's `not.toContain('✅ Operational')` list in `tests/unit/status-handler.test.ts`. When
the same plan adds a negative lock and a retired-phrase grep, exclude the lock file from the
grep's pathspec, or the check fails on correct code.

**Extended 2026-10-01** (`72f0433`, issue-73-micro-deps T3) — **`grep -rl … | grep -v
<word>` filters file *names*, not matching lines.** The plan's "no runtime import of
`ngeohash` left in `dist/`" check was `grep -rln "ngeohash" dist/ | grep -v vendor`.
It printed `dist/utils/geohash.js`, which is correct code: that file's *line* is
`import * as geohash from '../vendor/ngeohash.js'`, but its *name* does not contain
`vendor`. The check could only pass if the import were deleted. The check that asks
the real question greps for the bare specifier — `command grep -rnE
"['\"]ngeohash['\"]" dist/` — which no relative import can match. The same run met
the vacuous half once (T4): "antimeridian rows contain hashes from both sides of
the seam" held on **neither** tree, because `calculateBoundingBox` never wraps
longitude, so the check was unreachable rather than failing — compare a planned
non-vacuity check against the base tree before treating its failure as a
regression.


**Status:** active, **extended twice on 2026-09-01, again 2026-09-03 and 2026-09-25; shape 3 recurred 2026-09-28, 2026-09-29 and 2026-10-20** (error-help-link-by-service T2, `21db79e`: the impl plan's acceptance said the check "passes (`docs/` is edited; no version string changes)" on a branch whose T1 added 21 tests; the same 8 sites failed (4,682 → 4,703) and were left for `/release`. Three plans now. `/impl-plan` should write this acceptance as "passes except the test-count sites when a task adds tests". service-status-empty-answer T4, `119aae0` — an impl plan called `check-doc-versions.sh` "a regression check, not a conditional requirement" on a branch whose T2/T3 added 26 tests; 8 test-count sites failed, every other sub-check passed. Again in geocoding-rate-budget T6, `a95beb6`: the plan said the check was "unaffected" and "a no-op confirmation" on a branch whose T1–T3 added 21 tests; the same 8 sites failed (4,167 → 4,188), every version, tool-count and link row passed, and the counts were left for `/release`. Two consecutive plans in two days: any plan whose tasks add tests must expect this check red on count sites until `/release`). Lint candidate on the vacuous half — a plan-authoring check
could flag `git diff <ref>...<ref>` used as acceptance for a task whose file list
contains a file marked **new**. Related: [G10] (prove the hash is not vacuous —
same family, a check that cannot fail is not evidence), [G40] (a plan's claim
about test coverage is a grep, and greps are what this entry is about), [G49] (a
citation that drifts under an earlier edit — the same cross-task staleness, in a
document rather than a check).

---

## G42 — `update-docs-for-release.sh` aborts on a red suite *after* writing four files, and its own guard then blocks the retry

**Trigger:** `./scripts/update-docs-for-release.sh <bump> "<summary>"` exits with
`❌ Test suite is red — refusing to prepare a release`. The gate is offline
(unit + integration, no live file) since live-test-isolation, so treat the red as
a real failure until a captured log says otherwise.

**Rule:** do **not** commit, and do **not** re-run the script. Revert the four
files it already wrote, fix the failing test, then re-run the script from a
clean tree:

```bash
git checkout -- CHANGELOG.md package.json package-lock.json server.json
npm test 2>&1 | tee <scratch>/t.log   # read the failing name from the file
./scripts/update-docs-for-release.sh patch "<summary>"
```

**Why:** the abort sits at step 4 (`:177`), but steps 1–3 have already run —
`npm version` has rewritten `package.json` and `package-lock.json` (`:48`),
`server.json` is synced (`:53`), and `[Unreleased]` is already promoted into a
dated `## [X.Y.Z]` section with its compare-link definition emitted (`:61-155`).
So a "failed" run leaves a **half-prepared release in the working tree**, and the
script's own precondition at `:32` (`git diff --quiet package.json server.json
CHANGELOG.md`) then refuses the obvious retry with *"has uncommitted changes.
Commit or stash first."*

**One abort moved ahead of the writes, 2026-09-11 (issue-88 site half).** The
script now validates every doc count site before step 1
(`node scripts/lib/derived-facts.mjs validate-sites`, `:41-44`), so a **reworded
or duplicated** count site aborts with the tree **untouched** and needs no
recovery at all. The four-file recovery list in the Rule stays exactly right,
because the red suite at step 4 is now the only abort that still happens after a
write.

Both instinctive recoveries are wrong, and quietly:

- **Re-running after the suite goes green** trips `:32` — or, if you obeyed its
  advice and committed first, `npm version patch` reads the *already bumped*
  `package.json` and you ship **1.25.9** with 1.25.8's notes. The version is
  permanent once tagged.
- **Committing the partial state and hand-finishing it** skips steps 4–8
  entirely: the test count in five files, the tool count in six, the "New in"
  line and its three-item prune, `Last Updated` and the social preview.
  `check-doc-versions.sh` catches the counts; nothing catches the missing "New in" line.

The red is real often enough that it must not be auto-retried — but the flake is
common enough that the recovery is worth knowing by heart. Seen twice during
v1.25.8 prep (2026-08-28), both single-test, neither reproducible across six
subsequent full runs.

**A second-order trap, paid for in the same session:** if you pipe `npm test`
through a `grep` that selects only the summary lines, an intermittent red tells
you a test failed and **discards its name**, so you cannot tell a flake from a
regression without reproducing it. Capture to a file (`npm test 2>&1 | tee
<scratch>/t.log`) and grep the file, not the stream.

**The second-order trap recurred twice in one run, 2026-09-18**
(search-location-limit-bound, at T1's and T2's gates). Both times the gate was
run as `npm test 2>&1 | tail -8`, both times a single test failed out of 3,574
and then 3,582, and both times the name was gone with the stream — so the only
available move was a re-run, which came back 149/149 and then 150/150 green with
no edit in between. Two clean runs after a lost name is a **weaker** result than
one clean run after a known name: it establishes that the failure is not
reproducible, and says nothing about which subsystem flaked or whether the two
occurrences were even the same test. The branch's diff was two schema literals, a
comment, a new test file and eight doc counts, which cannot produce an
intermittent failure anywhere — that is what made the re-run conclusive here, and
it is an argument about the diff rather than evidence from the run. **Redirect
the first invocation**; there is no second chance at a name that was never
printed to a file, and each retry costs another ~70 s suite.

**Verify:** `sed -n '32,34p;157,189p' scripts/update-docs-for-release.sh` — the
precondition guard and the red-suite abort, with steps 1–3 between them.

**Status:** active, **second-order trap re-evidenced 2026-09-18**. Script
candidate: move the test run ahead of the first write, or trap a non-zero exit
and revert the four files the script itself touched. Related: [G30] (a first live lightning probe reports zero strikes — the other
"green means nothing yet" trap), [G10] (a check that cannot fail is not
evidence).

---

## G43 — A singleton "last result" field is not per-request across an `await`

**Trigger:** an async service method records the outcome of a call in an instance
field (`lastFailure`, `currentPhase`, `lastStatus`) and a caller reads that field
*separately*, after awaiting the method.

**Rule:** bind per-request metadata to the value the request returns — a
`WeakMap` keyed on the returned object, or one result envelope. Never communicate
a request's outcome through a `last*`/`current*`/phase field on a shared
singleton unless every caller is demonstrably serialized. Where the degraded
return is a bare `[]` or `{}`, allocate a **fresh** one per call: two calls that
both return the same shared literal collapse to one key.

**Why:** the MCP SDK starts every `tools/call` on its own promise chain
(`node_modules/@modelcontextprotocol/sdk/dist/esm/shared/protocol.js:284-367`) —
there is no per-server request queue — and this server's services are
module-level singletons. So any `await` inside a handler is a window in which
another request, or a background pre-warm, runs and overwrites the field. The
result is not a crash but a **swapped answer**: a successful query rendered under
a failed query's verdict, or a real failure erased by a healthy query's reset.
On a safety tool, that is a fabricated all-clear reached by a route no fixture
covering one request at a time can see.

**Verify:** start two calls on the same service, settle them in the *opposite*
order to their start, and assert each returned value carries only its own
metadata. Then make **both** fail and assert the two returned values are not the
same object (`expect(a).not.toBe(b)`) — a shared degraded literal passes the
first test and fails only this one, because in the first test only one side ever
takes the degraded path. Include any background pre-warm that calls the same
transport method.

**Evidence:** 2026-08-28 (`a6ad9ec`/`0ac76d0`, lightning-degradation-honesty
T1/T3, `Source: plan-review codex R1`). The plan as written specified
`lastFeedFailure` and `transportPhase` as instance fields, cleared at the top of
`getLightningStrikes` and written in its catch — while the handler read the getter
only after the method resolved, and the method suspends **10 seconds** at its
accumulation wait (`blitzortung.ts:605`). The interleaving B-clears →
B-waits-10s → A-fails-writes → B-reads renders a *successful* lightning query as
`⚪ UNKNOWN (LIVE FEED UNAVAILABLE)`. Caught at plan review, before any code
existed. Shipped as a `WeakMap<LightningStrike[], LightningFeedFailure>` with a
distinct array per degraded return, and an invocation-local phase passed as an
out-parameter so a pre-warm cannot move a query's phase.

**Status:** active. Related: [G20] (the sibling rule for a *synchronous* guard
flag — same class, opposite direction: G20 forbids introducing an await inside
the guard, G43 forbids relying on a field that spans one). Not lintable as
written, but a grep for `private last[A-Z]` / `private current[A-Z]` on a
singleton service is a plausible tripwire.

---

## G44 — A resolved subscribe promise does not cover a later stream disconnect

**Trigger:** a live-feed query awaits connect/subscribe, then *waits* or
accumulates for a window, while connection loss is delivered to an event listener
rather than to the promise it awaited.

**Rule:** track a monotonic connection-loss generation for the whole query
window. Capture it **after** the transport work resolves — not before — and
compare it before returning. Checking only the catch, or only a final
`isConnected`, misses event-delivered loss and misses loss followed by reconnect.

**Why:** `close` and post-connect `error` events do not reject an
already-resolved connect or subscribe promise, so the query's own catch never
runs and the result renders as a normal, complete answer. And `mqtt`'s
`reconnectPeriod` restores `isConnected` on its own, so a final boolean check can
read `true` across a real unmonitored gap. Capturing the generation *before*
transport work is the mirror-image error: an initial connect that mqtt retries
internally bumps the counter on its way to succeeding, and the query would be
flagged degraded after it had in fact connected.

**Verify:** connect and subscribe successfully, emit `close` during the
accumulation window, and assert the result is classified degraded. Run a second
variant that emits `connect` again before completion — that one is the case a
bare `isConnected` check cannot catch, and it is the only variant that goes red
if you delete the generation comparison alone (see [G32]'s partial-overlap rule).
Keep a no-`close` control.

**Evidence:** 2026-08-28 (`a6ad9ec`/`0ac76d0`, lightning-degradation-honesty
T1/T3, `Source: plan-review codex R2`). `blitzortung.ts`'s `close` handler only
set `isConnected = false` and warned, while `getLightningStrikes` waited 10 s
after subscribing and recorded failures in its catch alone — so a broker that
dropped mid-query rendered as `🟢 SAFE (LIMITED DATA)` explained as a first-query
cold start, the exact defect the plan existed to remove, on a second execution
path the plan had not enumerated.

**Status:** active. Related: [G43] (the per-query binding this classification is
carried on), [G9] (a live smoke test must rethrow what is not a transport
failure). Not lintable.
**Extended 2026-11-10** (`ef973a6`, lightning-reconnect-coverage): the generation check sees a loss
only **during** one query's collection window. A loss **between** queries, healed by mqtt.js before
the next one, is covered by a different mechanism: `getCoverageStart` clamps to the newest
`connect` (`lastConnectAt`). Lock: `tests/unit/lightning-reconnect-coverage.test.ts` C1.
**Corrected 2026-12-23** (`1fc44c69`, lightning-refused-tile): `lastConnectAt` is gone. A connect does
not prove that the broker took the subscriptions back, so `getCoverageStart` now starts at the
broker's latest acceptance on the current connection ([G314]). The lock is the same.

---

## G45 — A mutation only goes red where the contract can reach it

**Trigger:** running a plan's mutation check ([G13], [G32]) against a codebase
with the three-layer split — service fetches, pure util computes, handler
renders — or against any pair-wise contract where only one side takes the
mutated path.

**Rule:** before concluding a mutation is uncaught, check that the contract
**executes the layer the mutation lives in**. A plan that calls something a
"rendering contract" has named the *subject*, not the entry point: if the
mutation is in the handler's selection logic, a fixture handed straight to the
formatter can never reach it. Same for pairs — a contract asserting "A's outcome
and B's outcome differ" cannot catch a mutation that only manifests when A and B
take the *same* branch.

**Why:** the split is deliberate here, and it makes the cheap test the wrong
test. A hand-built response fixture is the natural way to pin rendered text, and
it is genuinely the right tool for the formatter's own branching — but every
computation that *chooses* what the fixture contains lives one layer up in the
handler. Two of this plan's contracts read naturally as formatter tests and were
written that way; both stayed green under the mutations they were specifically
written to catch, because the mutated lines never executed. The failure is quiet
in the worst way: the mutation check reports "no test catches this", and the
tempting response is to weaken the plan or manufacture a fixture, when the fix is
to re-drive the existing contract through the handler.

**Verify:** for each mutation, name the file and function it edits, then confirm
the failing contract's call stack actually enters that function — drive it
through the handler (module mock + `vi.resetModules()` re-import) rather than
through the pure renderer. If a mutation stays green, re-run it with the contract
re-pointed at the mutated layer *before* recording it as uncovered.

**Evidence:** 2026-08-28 (`0ac76d0`, lightning-degradation-honesty T3). Three
instances in one task: (a) the outage-message evaluation-order mutation lives in
`getLightningActivity`, so the formatter-only contract 6 stayed green until it was
re-driven through the handler; (b) the `!= null` → `!== null` mutation is the
*handler's* computation, not the formatter's `=== true` check, so a fixture with
the field hand-omitted proved nothing and a handler-path case with a bare
`vi.fn()` stub was needed; (c) the shared-degraded-array mutation ([G43]) cannot
be caught by an A-fails/B-succeeds contract at all, because only the failing side
touches the degraded-return path — catching it needed a new case where *both*
queries fail, asserting object identity.

**Extended 2026-08-29** (`1eec0c4`, issue-84 T3) — **a mutation also has to
*diverge*, not merely differ.** Checking that a newly-wired fetch was load-bearing,
the obvious mutation was to prefer the pre-existing value over the fetched one
(`gauge.flood ?? fetched`). It passed the entire suite — because the test helper
hands back the same object the other mock produced, so both branches evaluate to
the same value and the mutation is a no-op at every fixture. The mutation that
works is the one that removes the value entirely (never record the fetch): **20
tests red across four files.** Before recording a mutation as uncaught, check that
it produces a different value at the fixtures in play, not just different source.

**Extended 2026-09-01** (`a4252ca`, tool-name-single-source T4) — **a contract can
be one direction of a two-direction property, so the mutation that proves it is a
different mutation.** The plan predicted that deleting a dispatch arm would redden
both the "every name appears exactly once as a `case` label" contract *and* the
"the set of labels equals the set of names" contract. It reddened only the first,
because the second was implemented as *labels not in the name list* — and deleting
an arm creates no such label. Nothing was wrong: set equality is the **conjunction**
of the two contracts, one per direction, and a separate mutation (adding a bogus
`case 'get_tides':` arm) reddened the second and only the second, proving it
load-bearing rather than redundant. **Before concluding a contract is dead because
the mutation you expected to redden it did not, check whether it covers the
opposite direction and find the mutation that exercises that one.** The tempting
wrong move is to widen the test until it matches the plan's prediction, which
[G41] names directly: the plan's prediction of *which* contract fires is not the
contract.

**Extended again 2026-09-01** (`18489ed`, marine-sea-state-taxonomy T4) — **two
more ways a reachable contract stays green, both caught by the subagent before
commit.** (a) *The expectation was derived from the subject.* Contract 2
("marker severity is monotonic") first mapped each marker back to a tier by
reverse lookup through `SEA_STATE_TIERS` — the same table the mutation
swapped two markers in — so forward and reverse both read the mutated table
and the sequence was monotonic *after* the swap too. Fixed by pinning the five
expected markers as a literal independent of the table. **A derivation test
whose expected values come from the thing under test is self-consistent under
any permutation of it.** (b) *The contract re-called the pure formatter instead
of parsing what the handler rendered.* Contract 6 ("header, wave line and
legend agree") first compared the header against `formatSeaStateLegend()`
called inside the test, so a handler that hand-wrote a wrong legend row (the
rejected alternative) was invisible — the contract never read the handler's
legend at all. Fixed by parsing the legend rows out of the handler's returned
text. Same family as this entry's rule: reaching the layer is necessary, and
reading the layer's *output* rather than re-deriving it is the other half.

**Extended 2026-09-03** (`bc84256`/`f499cbb`, jma-service-residuals T1/T2) — **when
the deliverable is a *deletion*, run the discriminating mutation against the
post-deletion code, because the construct being deleted can be the thing that
absorbs the mutation.** The task was to remove an unreachable
`if (error instanceof JmaAreaDataUnavailableError) { throw error; }` from the
`onRejected` argument of `.then(onFulfilled, onRejected)` in `loadJmaAreas`
(`src/utils/jmaAreaResolver.ts`). The plan ordered a test first — `logger.error`
called exactly once on the empty-array guard — and prescribed the design's one
named-and-rejected alternative as the mutation that would prove it discriminates:
`.then(a, b)` → `.then(a).catch(b)`, which routes the guard's throw into the
handler. **Applied to the pre-deletion code it left the test green**, and reading
that as "the test is vacuous" or "the deadness claim is wrong" would both have
been wrong. The branch rethrows *without logging*, so it is **observationally
inert**: a reached handler and an unreached one produce the same single
`logger.error` call. Nothing could tell them apart while the branch stood — which
is a stronger deadness result than the plan claimed, not a weaker one, and it is
unfalsifiable by construction. The same mutation applied *with* the deletion in
place went red immediately (`expected "error" to be called 1 times, but got 2
times`, the second `'…failed to load'`), because the silent rethrow was gone and
the guard's error reached the handler's own logging.

The generalisation, and the planning rule that follows: **a construct whose only
effect is to re-emit what already happened cannot be proven dead by any test
while it is present.** A test written to protect its removal is not certifying
the *pre*-state; it is a lock on the *post*-state, and its discrimination check
belongs on the task that does the deleting, not on the task that writes the test.
A plan that puts the mutation check on the test-writing task will read a green
mutation and have no correct move available — the two tempting ones are to weaken
the deletion claim and to strengthen the test, and neither is the answer. Related
to this entry's 2026-08-29 extension (a mutation must *diverge*, not merely
differ): there the two branches computed the same value from the fixtures; here a
second, redundant suppressor sat between the mutation and the observable.

**Extended 2026-09-24** (`de5c6ff`, metar-fosberg T3) — **two rows of a plan's
mutation table were equivalent mutants by arithmetic, and one was visible only
by reading the guard it mutated.** (a) The design's row "route wind through the
prefs chain with normalize-back" converts knots → m/s → kn → mph:
`0.514444 × 1.943844 = 0.999998882736`, and nothing on that chain rounds, so no
`Math.round`ed index can tell it from the direct `knotsToMph`. The implementation
plan caught this at authoring and replaced the row with the *non-normalised*
mistakes (a display-unit value fed as °F or mph), which redden under metric and
`kn`. **A mutation through a round-trip of inverse, unrounded conversions is an
equivalent mutant; name the mistake that skips the normalisation instead.**
(b) Row M8, "`!== undefined` in place of `!= null`", was a no-op against the real
guard `x != null && Number.isFinite(x)`: `Number.isFinite` already rejects both
`null` and `undefined`, so swapping one conjunct changes nothing. The mutation
that reddens the JSON-`null` row drops the finiteness conjunct too (bare
`!== undefined`). **Before recording a guard mutation, check whether another
conjunct of the same guard already rejects what the mutation lets through.**
Both are this entry's 2026-08-29 rule — a mutation must diverge at the fixtures
in play — applied one stage earlier, to the mutation table as written.

**Extended 2026-09-30** (`e4ec0e3`, spacer-wake-recheck T2): **the order in which a test releases its waiters decides which mutation it can reach.** The plan's recurrence row resolved a re-sleeping waiter C before a newer waiter D, in the same turn. In that order C releases on its own first re-check, and D's re-check catches the gap. The single-re-check mutation (M2) therefore stayed green. Resolving D first means C's *second* wake has to re-check again, and M2 goes red on it. Before you list a mutation as red in a plan, walk the row by hand under that mutant.

**Extended 2026-10-01** (`b47bd04`, issue-73-micro-deps T2) — **a mutation can be
*equivalent*: no input reaches a different output, so no contract can redden it.**
The plan's mutation table for the vendored geohash codec listed "`ensure_valid_lat`
returns `lat` unchanged (no clamp)" beside five others. Five went red; that one
survived a differential sweep that already drove neighbours past both poles. The
clamp sits in front of `encode`'s bisection, which saturates: a latitude above 90 is
`> mid` at every step exactly as 90 is, so the clamp cannot change a single bit.
Proven, not argued — 0 of 2,952,000 `encode` calls (lat 90–1000 and its negative, 50
longitudes, precisions 1–12) differed from `encode(±90, …)`. Before recording a
surviving mutation as a test gap, ask whether *any* input could observe it, and
settle that with a sweep against the unmutated function; an equivalent mutant is
recorded as such, not "fixed" with a test that cannot exist.


**Extended 2026-11-09** (`56185c5`, vacuous-unit-tests T3) — **the redundant-term rule holds for a disjunction too, and a default reached only by omission needs an omitted-input row.** The NWPS radius guard is `typeof r !== 'number' || isNaN(r) || !isFinite(r)`. Deleting `isNaN` is equivalent, because `!isFinite(NaN)` is already true. Deleting `!isFinite` is the mutation that reddens. Separately, `?? EA_DEFAULT_RADIUS_KM` → `?? 50` survived a table of NaN, ±Infinity and string rows, because the invalid-value fallback assigns the same constant on its own line. Only `radius: undefined` reaches the `??`. When the same default is written at two sites, give each site an input that reaches it alone.

**Extended 2026-11-10** (`a7f5754`, river-gauge-staleness T3) — **a test that pins a rejected source behind a strip-on-merge is a lock on the merge, so a read-only mutation cannot redden it.** The Status line must ignore the detail endpoint's `inService` (G7). The planned mutation "read `inService?.enabled === false` from the merged gauge" reddened the `out_of_service` rows but **not** the row whose detail says out of service, because the fresh-copy merge `{ ...gauge, flood }` never carries `inService`, so the read is always `undefined`. Only a compound mutation — import the field at the merge **and** read it — reddens that row. When a plan's row says a rejected-source test reddens under a read mutation, check whether an upstream strip already makes the read unobservable; if so, record the row as a merge lock and run the compound mutation.

**Extended 2026-11-25** (`b4ddfa5`, historical-ttl-end-date T2) — **a mutation that swaps which
of two inputs a function reads is caught only by a case where the two inputs disagree.** The fix
changed `getObservations`' TTL from the range's start to its end. All three planned NOAA cases put
start and end on the same side of the seven-day window (start 3 days ago is recent whichever is read;
start 11 / end 10 days ago is final whichever is read), so reverting to the start stayed green. The
one case that discriminates is start outside the window, end inside it. When a plan's mutation is
"read A instead of B", list the cases by whether A and B give different answers, and require at
least one that does.

**Extended 2026-12-24** (plan review of meteoalarm-overseas, codex-R3) — **a fallback may already print the name you expect.** A routing test proved a new
territory table by the name "Bouvet Island", but `Intl.DisplayNames` gives that name for `BV` with no table at all. Check what the old route prints for the
raw code, and assert a sentence that only the new branch supplies.

**Status:** active, **extended 2026-08-29, twice on 2026-09-01, 2026-09-03, 2026-09-24, 2026-11-09, 2026-11-10, and 2026-11-25**. Related: [G13] (a fixture that cannot discriminate),
[G32] (mutating to every *rejected implementation* — this entry is about the
*entry point*, that one about the *alternative*), [G11] (read the real output),
[G41] (a plan's mechanical prediction is not the contract), [G57] (the run that
produced the 2026-08-29 extension). Not lintable.

## G46 — A docs task writes the plan's promise, not the code's behaviour

**Trigger:** a task whose deliverable is prose describing behaviour —
`docs/TOOLS.md`, `docs/ERROR_HANDLING.md`, `README.md`, a `CHANGELOG.md`
`[Unreleased]` entry, **or a `GOTCHAS.md` entry's `Trigger:` line rewritten for a
signal a sibling task just changed** — written from the design plan's own wording,
on a plan whose earlier tasks are already green.

**Rule:** every behavioural sentence a docs task publishes must name the test or
the live probe that proves it. A claim traced only to the design plan is a claim
about what was *intended*, and nothing downstream will catch the difference. If
the proof does not exist, the sentence is not ready to ship — narrow it to what
is proven, or go and make the code true, but do not publish it and move on.

**Why:** the docs task sits at the end of the run, after the gate has been green
for several commits, and its natural source is the plan paragraph that specified
the feature. That paragraph describes the design, which is exactly the thing the
implementation may have diverged from. Nothing between the sentence and the
registry re-reads it against the code: the unit suite asserts rendered output for
the states the tests construct, `check-doc-versions.sh` checks version, tool and
test counts rather than claims, and a diff review reads the diff — where the docs
and the code it describes both look correct in isolation. On a safety tool the
result is the project's own worst failure mode with the polarity reversed: not a
fabricated all-clear in the report, but a published promise the report does not
keep.

**Verify:** walk each behavioural claim the task adds and point it at a contract
name or a captured probe. Where the claim is about a *failure* path, induce the
failure rather than mocking it — the failure legs are where the divergence
hides, because they are the legs the happy-path tests never enter.

**Evidence:** 2026-08-28 (`a729a2d`, lightning-degradation-honesty T4; caught at
`/test-drive`, fixed by `09bcd5f`). Three shipped documents — `docs/TOOLS.md`
§11, `docs/ERROR_HANDLING.md`, and the `[Unreleased]` entry — published *"Strikes
already buffered from earlier monitoring still render during an outage. Buffered
ELEVATED, HIGH and EXTREME strikes retain their urgent verdict"*, taken verbatim
from the design plan. The service's catch returned `[]` on every transport
failure, so the buffer was never read on two of the four failure shapes,
including the one users hit most often. The suite was green at 2,797 tests, the
diff review filed three findings and none of them was this, and the handler's
buffered-outage message arm was *structurally unreachable* on those paths — dead
code that read as live. It surfaced only when a drive stood up a fake broker,
buffered a 5 km strike, killed the broker between queries, and read the rendered
report. The fix was one line.

**A literal string a reader will grep for is the sharpest case, 2026-08-30**
(`a93fb48`, issue-90 T2). Rewriting [G39]'s `Trigger:` for the warning that
`79ea177` had introduced one commit earlier, the curation task wrote the
annotation as `⚠ published, not yet visible on npm` — a fair paraphrase of the
plan's description and **a string the workflow does not emit**. The shipped text
begins `vX.Y.Z was accepted by npm but is not retrievable yet after 40 probes
over 600s`. A trigger line exists to be matched against a real signal, so a
plausible paraphrase is worse than a vague description: someone searching the run
log for the quoted words finds nothing and concludes the entry does not apply.
The source of truth was one `grep` away in the same branch. **When a rewritten
claim quotes a string, copy it from the artifact that emits it**, not from the
plan that specified it — and this holds for `GOTCHAS.md` itself, which is
otherwise easy to treat as notes rather than as published prose.


**Grep the tool's whole doc section for the old claim, not just the line the plan names, 2026-11-25**
(marine-placeholder-zero T5, `a522d8e`; found by plan-review copilot R2). The plan named `docs/TOOLS.md:708`.
The same behaviour was stated a second time, in the `Returns:` list at `:726` ("a gridpoint that publishes a
period but no height reads `⚪ Unknown`"), and the fix made it false. A behaviour change needs a search of the
tool's entire section for every sentence that describes it, because one tool's reference states the same
behaviour in several lists.

**Status:** active, **extended 2026-08-30 and 2026-11-25**. Related: [G11] (read the real
output), [G41] (test the acceptance check before obeying it), [G45] (a contract
that cannot reach its subject), [G60] (proving a workflow step's behaviour
outside CI — the harness that would have supplied the string). Not lintable —
the check is a human walking claims against proofs.

---

---

## G47 — A rate-limited upstream answers with a well-formed body that parses to a legitimate-looking zero, so every published count needs a positive control

**Trigger:** measuring a count from a live upstream in order to **publish** it — a
coverage table in a design plan, a number in a `CHANGELOG.md` bullet, a docs
sentence naming how many of something a region has. Also any out-of-band `curl`
standing in for what a service module fetches.

**Rule:** measure a **known-non-zero control** in the same batch, and treat the
whole batch as void unless the control comes back non-zero. Check for the
upstream's own error envelope *before* counting — `len(d.get('gauges') or [])`
reads a 429 error body as `0`. And reproduce the service's exact call shape:
NWPS's `/gauges` silently ignores the bbox filter without `srid=EPSG_4326`
(`src/services/noaa.ts:761`), so a hand-rolled query can measure something the
code never asks for.

**Why:** the failure is silent and it looks like data. NWPS enforces **10
requests / 5 minutes** and says so only inside the JSON body, alongside HTTP 429.
A sweep over Puerto Rico, the US Virgin Islands and Guam returned `0, 0, 0` —
a *plausible* answer, close to the truth, and one that would have been recorded
as confirming that no territory is gauged. Only the Nebraska control, which also
read `0` against a known 60, showed that nothing had been measured at all. Rate
limits are the common case against this host, not the exception: the same server
had already 429'd that run's rendered-output probes an hour earlier. And the
check that catches a *rendered* vacuity — [G10]'s construct grep — does not fire
on a bare number, because a number has no construct to grep for. The control row
is the numeric equivalent, and it is the only one available.

**Verify:** issue eleven `/gauges` bbox requests inside five minutes and read the
eleventh: HTTP 429 with
`{"error":{"message":"Rate limit exceeded. Limit: 10 requests / 5 minutes.",...}}`,
on which `d.get('gauges') or []` has length 0 and raises nothing.

**Evidence:** 2026-08-28 (`b2b8d82`, issue-85 river coverage disclosure T4). The
changelog bullet published *"Puerto Rico has 116 NWPS gauges while the US Virgin
Islands and Guam have none"*. Under [G46] that number was re-measured rather than
inherited from the design plan — and the first re-measure returned four zeros,
control included. After a ~7 minute backoff the real figures reproduced the plan
exactly: Nebraska **60**, Puerto Rico **116**, USVI **0**, Guam **0**. The same
run's T2 probes had hit the identical limit and rendered the handler's `catch`
block at all four points; they were discarded and re-run for the same reason.

**Budget the batch by requests, not by probes, 2026-08-29** (`17b2699`, issue-86
T3). The 10-per-5-minutes ceiling is easy to blow through while counting
correctly-but-wrongly: a river probe is **not one request**. An empty-branch
probe costs 1 (`/gauges` bbox), but a gauge-bearing probe costs **1 + up to 5**,
because `riverConditionsHandler.ts:327-331` fetches `getNWPSStageFlow` for every
shown gauge and the display cap is 5 (25 at `detail: "full"`). The issue-86 plan
budgeted *"≤ 9 `/gauges` calls"* for a batch whose gauge-bearing rows alone would
have issued 24, and a base-vs-branch pair of one such probe is 12 requests inside
20 seconds — self-inflicted 429s on the very rows the sweep exists to compare,
which then degrade to no-trend output and hash *identically* on both sides.
**Two levers, both used there:** split the batch into windows of ≤ 9 requests
with a ≥ 330 s gap, and shrink the gauge rows with a small `radius` (4 km at
Omaha returned 1 gauge, ~2 requests, and still expressed the `📊 **Found`
construct). Count the fan-out per probe before planning the windows.

**Status:** active, **extended 2026-08-29**. Related: [G10] (prove the hash is not vacuous — the same
failure with a number in place of rendered text), [G28] (a probe that fails
validation reports as a clean negative), [G4] (never trust the HTTP 200 alone —
here the status is 429 and the body is still well-formed JSON), [G48] (the
sibling from the same feature, where the unreal thing is an injected domain
*value* rather than a measured count), [G52] (a matrix axis the path ignores —
the same "this row is not evidence" family). Partly lintable: a measurement helper
that refuses to report unless a named control row is non-zero would close it
mechanically.

---

## G48 — A fixture can supply a value the live resolver never produces, so a passing, mutation-checked test proves nothing about production

**Trigger:** a test injects a **domain value** — a country code, currency, locale,
status enum, MIME type — through a fake, and a branch is selected by comparing that
value against a set. The risk is not the comparison; it is whether the upstream can
ever hand you that value at all.

**Rule:** before asserting on an injected domain value, **measure what the live
resolver returns for that same input**, at the exact parameters production sends.
If the two differ, the test is describing a world that does not exist. Assert on a
value the resolver can actually emit, and if a set member turns out unreachable, say
so where it is defined.

**Why:** this failure survives every check the project already runs. The test is
green, [G45]'s "the mutation must go red where the contract reaches it" is satisfied,
and even [G32]'s stronger form — mutate to the *rejected* implementation and confirm
exactly the right cases flip — passes cleanly, because the mutation and the fixture
share the same false premise. Nothing inside the suite can see it: the suite never
calls the resolver. Only reading real output at a real point can.

**Verify:** for each injected value, issue the live request the service issues and
compare. A set member that no live input can match is unreachable code, not tested
code.

**Evidence:** 2026-08-28, the `/test-drive` pass on issue-85 (river coverage
disclosure). `NWPS_COVERED_COUNTRIES = new Set(['us', 'pr'])` was chosen so that Guam
and the USVI — which NWPS does not gauge — would receive the coverage disclosure, and
three cases at `tests/unit/river-conditions-global.test.ts` injected `'pr'`, `'vi'`
and `'gu'` to prove it. The G32 mutation check widened the set to `{us, pr, vi, gu}`
and turned **exactly two** red, which read as strong evidence. But
`reverseCountry` asks Nominatim at `zoom=3`, and at country zoom OpenStreetMap
resolves **every US territory to `us`** — on the reverse path and on the forward path
`city_name` uses. So no live input produces `'pr'`, `'vi'` or `'gu'` for those
coordinates: Guam and the USVI match `us`, are treated as covered, and still render
the advice the issue was filed to remove — futile at Guam, which returns 0 gauges at
the maximum `radius: 500`. The `'pr'` member is unreachable; Puerto Rico is covered
because it resolves to `us`. Tracked in #86.

**The defect this entry recorded is fixed, and the entry's prediction was
confirmed under mutation, 2026-08-29** (`e2622f5` + `9447710`, issue #86).
Coverage now requires the `isInUS` boxes as well as the country set, so Guam and
the USVI render the disclosure live. The rule stands unchanged — what closed is
the instance, not the trap — and the run produced the cleanest demonstration of
it yet. Mutating the predicate back to the pre-fix form turned **exactly four**
tests red, all of them from the new block that injects `'us'` (the value the live
resolver actually emits); the three original seam cases injecting `'pr'`, `'vi'`
and `'gu'` stayed **green**, because the mutation and those fixtures share the
same false premise. A reviewer reading only the old block plus a green mutation
row would still have concluded the behaviour was pinned. Both blocks are now kept
deliberately: the injected-`us` block as the description of production, and the
injected-`pr`/`vi`/`gu` block as a seam pin on the *inclusion* of `pr` — no more
than that, with a header comment saying which is which.

**Corrected 2026-08-29 by `/diff-review` (claude), MINOR-1.** This paragraph and
the test header first claimed the injected-`pr`/`vi`/`gu` block was a seam pin on
"the set's contents", i.e. proof the set distinguishes `pr` from `vi`/`gu`. A
mutation disproved it: widening `NWPS_COVERED_COUNTRIES` to the wildfire tool's
`{us, pr, vi, gu}` left `tests/unit/river-conditions-global.test.ts` all-green
(**38 passed (38)** as measured at `938a8e0`), because the new `!inUsBoxes ||`
term short-circuits at Guam and the USVI before the set is read. Dropping `pr` still goes red (1), so inclusion is
pinned and exclusion is not. The lesson generalises past this entry and is filed as
[G54]: **after adding a short-circuit in front of an existing condition, mutate the
inner term and check the old block still goes red** — and where it does not, say
which alternative became indistinguishable rather than describing the block as
proof of the term it can no longer reach.

**A second instance, found and closed 2026-08-29** (`b45aaba`, issue #84). This
entry's own shape, in the fixture direction rather than the resolver direction:
`riverConditions.test.ts` and `river-band-rounding.test.ts` injected
`flood: { categories: { action: 8, minor: 10, ... } }` — flat numbers — and
`HistoricCrest` fixtures with `{ value, date, description }`. **NWPS has never
returned either shape**; the categories are `{ stage, flow }` objects and there is
no `description` field upstream at all. Every one of those tests was green,
mutation-checked, and describing a world that does not exist, which is why three
renderers could sit in the tree for months rendering nothing. The closure is the
mechanism this entry asks for, made permanent: three real `GET /gauges/{lid}`
responses committed under `tests/fixtures/` and driven through the renderer
offline (`tests/unit/nwps-gauge-shape.test.ts`), so a future divergence between
what the fixtures assert and what NWPS sends fails a test instead of shipping.
This established the repo's first committed-capture convention — there was no
`tests/fixtures/` before it.

**The same gap between assumed and live values can make a whole branch
unreachable, 2026-09-03** (japan-alerts T12). A design plan stated that a
disputed-territory area "resolves normally and renders an explicit
no-issuing-office note". True of the *resolver*; false of the *routing*. Live,
`NominatimService.reverseCountry` returns **`'ru'`** for 44.0/145.8, so the point
never reaches the Japanese branch at all and renders through Google as Russia.
The branch is correct, tested, and simply not reachable via bare coordinates —
only via a saved location or geocoded `city_name` carrying the country. Check a
routing assumption by calling the live resolver at the exact coordinate, the
same way this entry's original instance checks a fixture's value; a probe aimed
at that branch otherwise comes back a plausible clean negative ([G28]).

**A third instance, closed 2026-09-08** (`f5d51a3` + `da29508`,
forecast-auto-source-contract). This entry in its purest form, and the longest-lived:
**four** NOAA forecast fixtures supplied `properties.updated`, a key the live NWS forecast
API does not send and never has — the wire's key set is exactly `elevation,
forecastGenerator, generatedAt, periods, units, updateTime, validTimes` on both products.
So `formatNOAAForecast`'s `**Updated:**` line was gated on a field that never arrived, and
it had therefore **never rendered in production for the project's entire history** while the
suite stayed green. The mutation check was available and would have proved nothing: the
fixtures and the handler shared the same false premise. Two details worth carrying: the
fixture that mattered most was an **integration** fake feeding the real handler
(`tests/integration/almanac.test.ts`), found only by enumerating the whole repo rather than
the three unit builders a plan had named; and the sweep's **base** column stated the defect
in one line — `**Updated:**` grep count `0` at every probe including both US points.

**Status:** active — the rule, with its original instance closed. Related: [G45] (a mutation only goes red where the contract can
reach it — this is the case where it goes red for the wrong reason), [G32] (mutating
to the rejected implementation, which shares the fixture's premise and so cannot
expose it), [G11] (read the real output — the only check that caught this), [G47]
(the sibling from the same branch, where the *number* rather than the *value* was
unreal), [G51] (this entry read backwards — the wire produces a value the *type*
denies). Not lintable: nothing in the type system distinguishes a reachable domain
value from an unreachable one.

## G49 — A re-based line citation computed by arithmetic is wrong twice over: the diff's line count is not the file's growth, and the cited line is often not the construct

**Trigger:** a release moves a file that other documents cite by line number — a
roadmap row, a plan's `## Docs impact`, an open-check block, a review anchor — and
you update those citations to keep them usable.

**Rule:** **measure the new line number; never derive it.** Grep the construct in the
new file and read the number back. Two independent errors hide in the arithmetic, and
they do not cancel:

- `git diff --stat` reports **changed** lines (insertions + deletions), not net
  growth. A hunk that rewrites ten lines and adds one reports `11`, and the file grew
  by one.
- The cited line may name a **call site** rather than the definition, or a sentence
  inside a block rather than the block's opening. Two constructs that share a name sit
  at different offsets and shift by different amounts if any hunk lands between them.

**Why:** a stale citation is inert — the next reader greps and finds the construct
anyway. A *confidently wrong* one is worse: it is precise, it is freshly stamped with
the release that supposedly verified it, and it sends the next `/design-plan` to read
the wrong part of the file. The failure is silent in both directions — nothing
compiles these numbers and no gate checks them, so the error survives until someone
acts on it.

**Verify:** for each citation, `grep -n` the construct in the new file and in the base
(`git show <base>:<path>`). Confirm the base number matches what the document actually
claims before trusting your reading of what it meant; if it does not, the citation was
already describing a different construct and re-basing it by any method would have
carried that error forward.

**Evidence:** 2026-08-28, the v1.25.10 release (issue-85 river coverage disclosure).
Three figures were written into `ROADMAP.md` by arithmetic and all three were wrong.
The merge stat's `54` was taken as the file's growth; `riverConditionsHandler.ts` went
from 803 to 843 lines, so the real shift below the change was **+40**. The row-7
citation `deriveFloodCategory:739` was read as the function definition and re-based to
`:793`; `:739` was the **call site** (now `:779`) and the definition was at `:777`
(now `:817`). And the long-standing `catch`-boundary citation `:311` was not the
`catch` at all — that was at `:306` (now `:346`) — but the coverage sentence inside it
(now `:351`). Caught only by grepping the file to check a number already written down.

**Evidence, 2026-09-09** (`dfde51a`, issue-88-tool-count-source T8): the largest
sample this entry has. Deleting 24 lines from `check-doc-versions.sh` and editing
`update-docs-for-release.sh`'s steps 4-5 shifted **18** citations across five
entries (G12, G14, G15, G38, G42). Every one was re-measured by grepping its
construct in both the new file and the base. **Four of the eighteen were already
stale on the base**, before the run touched anything — which is exactly the case
this entry's Verify line tells you to test for, and it fired at 22%:

- G14's `update-docs-for-release.sh:139` named a line inside the CHANGELOG
  link-block heredoc, not the suite run. The suite run was at `:154` on the base
  and is *still* at `:154` — arithmetic would have "corrected" a citation that
  never needed moving, to a line that was never right.
- G14's and G15's `:257` was 15 lines short of the checker invocation at `:272`.
- G12's `README.md:346` was 44 lines short of `:390`, while that same entry's
  Status line already recorded the comment as having "moved twice (346 → 381)" —
  the entry knew, and its own Why paragraph kept the oldest value anyway.
- G12's `update-docs-for-release.sh:219-222` was **mis-attributed rather than
  merely shifted**: on the base that range is the `CLAUDE.md` sed block, and the
  `docs/README.md` block it claimed to name was at `:229-232`. No amount of
  re-basing arithmetic recovers a citation pointing at the wrong construct.

The inverse also happened once and is worth the same weight: the implementation
plan *predicted* G42's `:167` would be stale, and it was **accurate** — it moved
only because of the run's own edit. So a plan's guess about which citations have
rotted is itself a claim to measure, in both directions.

**Status:** active. Related: [G11] (read the real thing rather than trusting a
derivation), [G46] (a docs task writes the plan's promise rather than the code's
behaviour — the same class, one level up: a document asserting what it did not
measure). Not lintable, but nearly so: a checker that greps each `path.ts:NNN`
citation in the roadmap and reports the ones whose line no longer holds the named
construct would catch every instance of this.


## G50 — A task's temporary verification write counts against `parallel-safe`, and its backup path must be task-scoped

**Trigger:** two tasks marked `parallel-safe` on disjoint `Files:` lists, where
either one's self-check temporarily edits, generates, or restores a live
worktree file that appears in **neither** list — the classic case being "widen
the type file, run `tsc`, restore it".

**Rule:** put temporary verification writes and their backup paths in the
parallel touch-set. Serialize the tasks, or give each an isolated worktree.
Back up to a **task-scoped `mktemp`** restored by a shell `trap`, never a
shared literal path:

```bash
BACKUP=$(mktemp); trap 'cp "$BACKUP" <file>; rm -f "$BACKUP"' EXIT
cp <file> "$BACKUP"
```

Confirm the restore landed (`git diff --quiet <file>`) before handing back, and
run nothing else against the worktree while the mutation is in flight.

**Why:** two failure modes, both quiet. A sibling task's gate observes the
transient state and goes **red on work that is correct** — here the widened type
file reports 59 errors tree-wide. And two overlapping backup/restore loops
sharing one path can restore an already-mutated backup, leaving the mutation in
the worktree permanently, where the next commit sweeps it up. The reader's
disjointness test passes on a false reading, because the mutated file is in
neither `Files:` list — which is exactly what makes this worth an entry rather
than leaving it to judgment.

**Verify:** take any plan whose task self-check mutates a shared file, and check
whether that file appears in the task's `Files:` list. If it does not, the
`parallel-safe` marker was decided on incomplete information.

**Evidence:** filed as a candidate by the Codex plan review of
openmeteo-nullable-series-types (2026-08-28), which found T2 and T3 marked
`parallel-safe` while both rewrote `src/types/openmeteo.ts` through a shared
literal `/tmp-backup`. Triage found that path **unwritable in this environment**
(`/tmp-backup` is at the filesystem root), so the self-check could not have run
at all — a second, independent reason the literal path is wrong. Confirmed in
the run: serialized T2→T3→T4 with `mktemp`+`trap` backups, and every restore
verified clean (`7e946d7`, `8b87f0b`, `dc4b8be`). This project had already lost
orchestrator edits once to a subagent mutating the shared tree.

**Status:** active; **narrowed by [G89] 2026-09-09** — this entry covers a
temporary write to a file in *neither* task's list. When the mutated file is in
the mutating task's own list and the sibling merely *runs the suite*, the pair
still looks disjoint and G89 is the entry that catches it. Related: [G27]
(restore by file copy, never `git checkout --` — the same backup discipline for
the uncommitted-fix case), [G89], [G90].

---

## G51 — Widening a type does not make a value newly reachable; it only stops the compiler denying it

**Trigger:** landing a null-guard, range-guard, or variant-guard ahead of the
type change that will admit the value — and reasoning about when the guard
"becomes live".

**Rule:** a declaration is a claim about the wire, not a control over it. If the
upstream already sends the value, the guard is load-bearing **the moment it
lands**, and the type change only stops the compiler certifying the old code as
safe. Never describe a guard as "not yet reachable until the types widen", and
never defer landing one on that reasoning.

**Why:** the inference is seductive precisely on the plans where it is most
wrong. On a type-honesty plan the guards land first (so every commit stays
green) and the widening lands last as the completeness proof, so a builder sees
"my guard compiles against `number[]`" and concludes nothing can reach it yet.
The opposite is true: the reason the plan exists is that the wire has been
sending `null` all along while the type denied it, and the guard is what stops
`Math.round(null)` rendering a fabricated `0`. Believing the guard is inert
invites skipping its live verification, or writing a changelog sentence in the
future tense for behaviour that is already live.

**Verify:** for the value in question, issue the request production issues and
read the raw upstream body — not the parsed object, whose type is the thing in
question. If the wire carries the value, reachability predates the declaration.

**Evidence:** 2026-08-28 (`04765a3`, openmeteo-nullable-series-types T4). The
builder's own Surprises section reported that its live probe returned non-null
temperatures, then concluded *"nothing in the current build makes a null value
reach these lines yet — this becomes reachable once T5 lands the wider types"*.
Open-Meteo answers HTTP 200 with JSON `null` past a model's horizon regardless
of what `src/types/openmeteo.ts` says; T5 changed what the compiler permits,
never what the wire sends.

**A second shape, 2026-09-08** (`f5d51a3`, forecast-auto-source-contract T1): not a
nullability widening but a **field-name** one. `ForecastProperties.updated` was declared
`updated: string` — required — for a field the wire has never sent, so the compiler
certified the guard reading it as safe while the guard was silently false in production
from the day it was written. The plan wrote the rule into the task text in advance and the
changelog bullet was written in the past tense; nothing "became" reachable. The general
form is worth stating: **a required declaration is as much a false claim about the wire as
a non-nullable one**, and `makeRequest<T>` performs no runtime validation, so the generic
is an assertion over the axios body rather than a check on it.

**Status:** active. **Re-confirmed live 2026-09-01** (`0e63f8c`, `3adc2d2`,
openmeteo-nullable-scalar-types T1/T3): the raw Open-Meteo marine body carried
`wind_wave_peak_period: null, swell_wave_peak_period: null` at Sydney Heads and
at 30,-60, and the air-quality body carried `ammonia: null` at Denver, on the
day the guards landed and five commits before the type widened; base rendered
`N/A`, the guard commits omitted the line. The plan wrote this rule into every
task ("do not describe these guards as not yet reachable") and no subagent
repeated the 2026-08-28 inference. Related: [G48] (a fixture can supply a value the live
resolver never produces — this is that entry read backwards: the live resolver
produces a value the *type* denies), [G11] (read the real output). Not
lintable — it is a claim about the upstream, not about the code.

## G52 — A probe-matrix axis the code under test never reads produces duplicate rows that look like independent coverage

**Trigger:** reporting a verification matrix with more than one axis — the
bindings' standing **unit system × provider path** matrix, a detail-level sweep,
a locale or preset axis — where each cell is presented as its own row of
evidence.

**Rule:** before reporting the matrix, confirm the **render path under test
actually reads that axis**. Grep the formatter for the resolver
(`resolveUnitPreferences`, the detail parameter, the preset lookup) and check it
is called *on the path you probed*, not merely somewhere in the file. An axis
the path ignores yields N identical rows, and N identical rows are one probe
reported N times. Say which axis was real and which collapsed, rather than
publishing a cell count that overstates what was exercised.

**Why:** the arithmetic is silently flattering and every row looks healthy. The
rows are not vacuous in [G10]'s sense — the construct is present, the feed is up,
the hashes match for the right reason — so the construct grep, the positive
control and the byte-identity comparison all pass while the matrix proves a
fraction of what its shape claims. The failure compounds with a base-vs-branch
sweep: identical hashes *across* trees are the result you want, and identical
hashes *across the axis* sit in the same table looking equally like success. It
also mis-aims future work, because the matrix is the record a later plan reads
to decide what is already covered.

**Verify:** take any two cells of the matrix that differ only in the axis and
`diff` their raw outputs. Identical bytes mean the axis collapsed; then grep the
formatter that produced them for the axis's resolver and confirm whether the call
exists on that path at all.

**Evidence:** 2026-08-29 (`17b2699`, issue-86 territory NWPS coverage T3). The
byte-identity sweep ran four subjects in **imperial and metric**, eight rows, all
identical across trees with non-zero construct counts. Four of those rows were
duplicates: `resolveUnitPreferences` is called at
`riverConditionsHandler.ts:463`, inside `formatOpenMeteoRiverConditions`
(`:446`–), and **`formatNOAARiverConditions` (`:227`–`:397`) never calls it** —
the NOAA path renders distances dual unconditionally (`50 km (31.1 miles)`,
`1.4 km (0.9 mi)`) and gauge stage in NWPS's native feet. So `units: "metric"` is
a no-op there and `omaha-imp` hashed identically to `omaha-met` for a reason that
had nothing to do with the change under test. Caught by diffing the two branch
outputs against each other rather than only against their base counterparts. The
real metric evidence came from the Open-Meteo path, which does honour the
preference (`3.6 m³/s (127 ft³/s)`). Recorded as an observation rather than
fixed: it is pre-existing, `units` is undocumented for `get_river_conditions`,
and the plan was scoped to one predicate in an F1 file.

**The prediction runs the other way too, 2026-09-02** (`b4b18a3`,
noaa-forecast-horizon-disclosure T3) — **a plan can assert an axis collapses when
it does not, and instruct the run to report two real rows as one.** The plan told
the sweep to expect `get_weather_summary` at its default `detail` and at an
explicit `standard` to be *identical to each other* on the branch, citing this
entry, and to "report as one probe with a note". Measured: 2,093 bytes against
2,950. The forecast section **does** read `detail` — `summary` omits each
period's `detailedForecast` prose that `standard` prints — and the same gap is
present between the two **base** cells, so it is pre-existing rather than
introduced. The error was in the safe direction (the matrix under-claimed), but
the instruction would have discarded a genuine row. This is the [G19] 2026-08-27
clause applied one step earlier: *check whether the section under test reads
`detail`* before predicting either that the paths diverge **or** that they
collapse. **The Verify line below decides it in one `diff`; do not settle it from
the plan's prose in either direction.**

**Status:** active, **extended 2026-09-02**. Related: [G10] (the same "this row proves nothing" family,
where the cause is a failing feed or a subject that cannot express the
construct — here the feed is healthy and the subject is fine, and it is the
*axis* that is inert), [G47] (the numeric sibling), [G11] (reading the output is
what exposed it), [G19] (whether the section reads `detail` at all). Partly lintable — a matrix helper that diffs sibling cells and
refuses to count identical ones as separate rows would close it mechanically.

## G53 — Promoting a routing heuristic to a rendered claim inherits every edge it was allowed to get wrong

**Trigger:** a predicate that only ever *chose a data source* starts also deciding
what the output *asserts* — a bounding box, a locale guess, a tier lookup that now
selects between "here is your data" and "we do not cover you".

**Rule:** re-audit the predicate's edges against the thing it is now claiming, not
against the thing it used to route. A box that is 95% right is fine for "which
upstream do I ask"; the wrong 5% costs one extra API call. The same box behind a
sentence that names a jurisdiction is a false statement about that jurisdiction.
Enumerate the extremes of every region the *rendered text* names by name, not only
the ones the original routing cared about.

**Why:** the promotion is invisible in the diff — the predicate is unchanged, only
its consumer is new — so a reviewer checking "did `isInUS` change?" gets a clean
answer and stops. And the plan's own safety argument reads as airtight ("this can
only add disclosures, and only at points routing already refuses"), which is true
and still permits a false claim, because "routed elsewhere" and "not covered" are
different statements about the same coordinate.

**Evidence:** 2026-08-29, issue-86 territory NWPS coverage, caught by
`/diff-review` as MAJOR-1. `isInUS` (`src/utils/geography.ts`) became decisive for
the NWPS coverage disclosure. Its Puerto Rico box stopped at `18.5 N` / `-67.3 W`;
the island reaches `18.5208 N` (Punta Agujereada) and Mona Island sits at
`-67.89 W`. So
`{ latitude: 18.5208, longitude: -67.15, radius: 10, source: 'noaa' }` rendered
"NWPS gauges rivers in the United States and **Puerto Rico** only, and this
location appears to be outside that coverage" at a point in Puerto Rico with 13
NWPS gauges inside 50 km and the nearest at 14.04 km — while `main` rendered the
correct, actionable "Try expanding the search radius" for the identical call. The
design plan checked the box edges against Key West, Eastport, Northwest Angle,
Utqiaġvik and Adak — every CONUS and Alaska extreme — and never checked Puerto
Rico's, the one place the sentence names. Fixed by widening the box to the
Commonwealth's real extent (`17.85–18.55 N`, `-67.95` to `-65.2 W`).

**Verify:** for each region the rendered string names, look up that region's true
bounding extremes and evaluate the predicate at all four. Partly lintable: a
coverage predicate and the place-names in the string it selects could be
cross-checked against a gazetteer.

**The same promotion happens to a *label*, not only to a predicate, 2026-09-03**
(`d868c6a` / `bd4a81f`, japan-alerts T1 and T8). An upstream's display label for
one entity can be **byte-identical to a different, real entity's**, which is
harmless while it is only a map caption and false the moment it is rendered
beside a claim. JMA's class10 GeoJSON labels the office-less `hoppo` feature
`根室地方` / `Nemuro` — the same string as real area `014010`, which *does* have
an issuing office and *does* receive warnings. Rendering "no office issues
warnings for 根室地方 (Nemuro)" is a false statement about 014010. And the
non-uniqueness is not a one-off: `北部` / "Northern Region" labels **17**
different class10 areas and `南部` / "Southern Region" **18**, because they are
prefecture sub-region names meaningful only beside their parent office. Two
rules follow — key a no-data branch off the structural fact (`officeCode ===
undefined`) and print **no** label for it, and never render an upstream label as
though it identified a place without the context that disambiguates it. A
generated artifact should reproduce its source rather than rename anything, so
the fix belongs at the render site and the trap belongs in the artifact's own
header.

**Also, the other direction (2026-11-29, nws-discussion-spc-outlook, plan-review codex-R1):** a
**positive-assertion-only** pre-filter (the critical-alert banner's box-gated `MP` rule) cannot back a
**negative** sentence either. Its narrowness is safe only because a `false` renders nothing. Reused
for `include_discussion`'s "outside the area they serve", it would have told Pagan (NWS answers 200
there) that NWS does not serve it. The fix is a second, deliberately **wide** predicate,
`isNwsOfficeCandidate` (`src/utils/nwsJurisdiction.ts`, `2826dd7`), whose false positive costs one
`/points` request that fails into a still-true note. Ask which way a predicate's error renders before
reusing it.

**Status:** active. Related: [G48] (the same feature one level down — the resolver
value the fixture could not produce), [G54] (the sibling from the same review —
the short-circuit that predicate introduced), [G11] (reading the output is what
exposes it), [G4] (empty vs not-covered are different claims).

## G54 — A short-circuited term makes every test downstream of it degenerate, and the block still passes

**Trigger:** adding a conjunct or disjunct in front of an existing condition —
`!inBoxes || (existing)`, `if (!enabled) return; …` — where existing tests
exercised the second term at inputs the first term now decides on its own.

**Rule:** after adding the short-circuit, mutate the **second** term and check the
old block still goes red. Where it does not, the old tests are no longer pinning
what their names say; re-point them at inputs the short-circuit does not swallow,
or relabel them for what they now cover. Do not describe them as proof of the inner
term — write down which alternative became behaviourally indistinguishable, per
[G32].

**Why:** the block keeps passing, so nothing signals the loss. Its *comment* is
usually rewritten in the same diff to explain why it still holds, which is the
moment the false claim gets committed — and it is committed into a lock file, the
artifact the next plan trusts most.

**Evidence:** 2026-08-29, issue-86 territory NWPS coverage, caught by
`/diff-review` as MINOR-1. After
`outsideCoverage = !inUsBoxes || (countryCode !== null && !NWPS_COVERED_COUNTRIES.has(countryCode))`,
mutating the set to `{us, pr, vi, gu}` — the NIFC set the handler comment says it
is "deliberately NOT" — left `tests/unit/river-conditions-global.test.ts`
all-green (**38 passed (38)** as measured at `938a8e0`), because `GUAM_POINT` and
`VIRGIN_ISLANDS_POINT` are outside every box and never reach the set. Dropping `pr` still went red (1), so the block
pins inclusion and not exclusion. The diff's rewritten header nevertheless called
it "proof `NWPS_COVERED_COUNTRIES` distinguishes `pr` from `vi`/`gu` as written",
and [G48] repeated the claim; both were corrected.

**Verify:** mutate each term of the compound condition separately and record which
tests go red per term. A term with no red is unpinned regardless of how many tests
sit in the block.

**Verify line run clean, 2026-09-18** (`9cffd30`, nws-alert-jurisdiction T2) — the
first time this entry's trigger fired and the answer was "both terms pin
something". `isInUS(...) || isInNwsTerritory(...)` is exactly the short-circuit
shape. Mutating `isInUS` to `false` turns **9** cases red, every one of them a
bare-US-coordinate case; mutating `isInNwsTerritory` to `false` turns **13** red,
all territory cases. The two red sets are **disjoint**, which is the strongest
form of the answer this entry asks for: neither term was swallowed by the other,
and the pre-existing block's name still describes what it covers. Recording a
clean run matters as much as recording a dirty one — the entry is about
*measuring*, not about expecting a loss.

**Status:** active. Related: [G32] (mutate to every rejected implementation and
report the divergence set), [G45] (a mutation only goes red where the contract
reaches it), [G13] (a fixture degenerate along one axis), [G53] (the sibling from
the same review — what the short-circuited predicate was deciding), [G99] (the
case where the *added* term is a conjunction inside a fast path, and dropping it
reddens nothing unless the cross-product cell was written).

**Verify line run clean, 2026-10-02** (`70e350b`, lightning-antimeridian-bbox T3). `lonInBox`
adds two wrapped disjuncts in front of the plain interval test. Forcing the plain term to `false` turns
36 red, including the pre-existing `geohash.test.ts` "should increase tile count with larger radius".
Dropping the wrapped terms turns 10 red, all in `tests/unit/geohash-antimeridian.test.ts`. Both terms
are pinned.

## G56 — A missing-data sentinel can have more than one encoding, so swapping a truthy guard for a real-value guard un-suppresses the second one

**Trigger:** replacing `if (value)` with `if (isRealValue(value))` (or any
explicit sentinel guard) on a third-party numeric field, to fix a sentinel that
was rendering literally.

**Rule:** before swapping, enumerate **every** value the upstream uses for "not
recorded" on that field, over a real capture — not just the one in the bug
report. Truthiness suppresses `0`, `NaN`, `null`, `undefined` and `""` all at
once; a sentinel guard suppresses exactly what you name and **admits everything
else**, so the swap is a widening in the direction nobody is looking. Where `0`
is a real reading for the field (a stage, a temperature) keep it; where `0` is
physically impossible for the quantity (a flood crest's flow, a wind speed at a
recorded gust), it is a second sentinel and must be excluded explicitly.

**Why:** the old guard was wrong *and* was hiding the second encoding by
accident, so the fix looks strictly like an improvement and is a regression on
the majority of rows. It cannot be caught by the test that motivated the change,
because that test asserts on the sentinel you already knew about. Nothing else
in the suite is likely to assert on the field at all — a "no clause rendered" case
is the assertion nobody writes.

**Verify:** over a committed capture, count the field's distinct values and how
many rows each guard admits. `flow` on PRTO3's 26 recent crests: 20 zeros, 1
`-9999`, 5 real. Truthy admits 5; `isRealValue` alone admits 25; the correct
guard admits 5.

**Evidence:** 2026-08-29 (`1c4c052`, issue-84 flood thresholds, found during T2).
`riverConditionsHandler`'s crest renderer used `if (crest.flow)`, which the design
plan correctly identified as wrong — a live `-9999` is truthy and would print
`(-9999 cfs)`. T1 replaced it with `isRealValue(crest.flow)`, whose sentinel
cutoff is `-900`. But NWPS also encodes an unrecorded crest flow as **`0`**, and
`isRealValue(0)` is true, so **20 of PRTO3's 26 recent crest rows started
rendering `(0 cfs)`** — including the 1996 Willamette flood at 28.55 ft, a crest
that self-evidently did not have zero flow. Caught by rendering the committed
capture and reading it ([G11]); **no assertion in the suite covered a crest flow
clause at all**, so both the old and new behaviour were green. The implementation
plan's own acceptance bullet had specified the right answer ("one whose `flow` is
`0` renders no clause") and the code did not match it — the plan was more correct
than the code, which is the reverse of the usual direction and easy to miss.

**Evidence, third instance:** 2026-11-10 (`509c78d`, `889452e`, RF-26 wildfire perimeter
distance). Swapping the truthy guards on NIFC's origin and discovery date admitted `0` for
both, as this entry predicts: a `0` origin would be measured to the equator and dropped by
the radius filter, and epoch `0` would print `1/1/1970`. Both are now excluded explicitly,
because no NIFC-covered fire sits at `0` latitude or longitude or was discovered in 1970.
**The enumeration itself has a trap on ArcGIS:** `attr_FireDiscoveryDateTime = 0` answers
**HTTP 400** ("Unable to perform query"), because the field is `esriFieldTypeDate` and a
numeric literal is invalid SQL there. Count epoch zero with a timestamp literal —
`attr_FireDiscoveryDateTime < TIMESTAMP '1971-01-01 00:00:00'` — and pair it with the
complement (`>= TIMESTAMP '1971-01-01 00:00:00'`) as the control, which must equal the
`1=1` total. A 400 on the `= 0` form is not a zero count.

**Evidence, fourth instance:** 2026-12-27 (small faults 1230). The same NWPS crest list has two
more marks: `-1` and `-0.999` for a height not on record (16 and 152 of 10,299 rows from 165
gauges, each with a real flow beside it), and `-1` for a flow (108 rows). They printed as
`-1.00 ft` and `(-1 cfs)`. They count as marks in the crest list only, never for a reading: a tide
gauge can stand at exactly -1 ft, and two did on the day of the count.

**Status:** active. Related: [G11] (read the rendered output — the only check
that caught this), [G4] (never trust the HTTP 200 alone), [G51] (the wire sends
what the type denies; here the wire sends two things where the guard names one),
[G47] (the sibling where the unreal thing is a measured count). Partly lintable:
a grep for `isRealValue(` on a field whose capture contains a `0` could flag
candidates, but only a human can say whether `0` is meaningful for that quantity.

---

## G57 — A plan's per-file instruction is applied per *object*, and the object count moves while the run is in flight

**Trigger:** a task says "add X to the mock/config/registration in these N files",
or any acceptance check written as a per-file grep, on a plan whose earlier tasks
create or extend those same files.

**Rule:** enumerate and patch **every object literal**, not one per file, and
write the acceptance as a per-object check that a partial application fails.
Then **re-enumerate at execution time** rather than trusting the plan's count:
a task that adds test files changes the denominator for every later task, and the
plan was written before those files existed.

**Why:** a per-file grep goes green on a partial application — it finds the one
literal you did patch and says nothing about the three you did not. Where the
call being wired sits inside `Promise.allSettled`, an unwired object throws
`TypeError: not a function`, rejects, and is **swallowed by the very batch the
task is adding**: the suite stays green while the new code path is never
exercised. The number in the plan is the most confident-looking part of the
instruction and the part most likely to be stale.

**Verify:** `grep -c` the object-literal opener and the property in each affected
file and compare the two counts per file. Then mutate the *feature* — not the
mock — so that the wiring being real is what the suite depends on: dropping the
fetched result on the floor should go red.

**Evidence:** 2026-08-29 (`1eec0c4`, issue-84 flood thresholds T3). Raised by the
Copilot `/plan-review` leg as R2 and applied as amendment **B2** before the run:
the plan said "add `getNWPSGauge: vi.fn()` to the mock object in all three files",
but `riverConditions.test.ts` alone held **three** `noaaService` literals, and the
one at `:86` already omitted `getNWPSStageFlow` while passing — the swallow was
already realised in the tree, not hypothetical. **The run then moved the count
again:** T2 added two more literals to that file and created
`nwps-gauge-shape.test.ts`, so execution found **eight** literals across four
files where the reviewed plan named five across three. B2's per-object grep held;
the per-file version it replaced would have passed at five of eight. Verified
load-bearing by mutating the handler to never record the fetched detail — **20
tests red across four files**. Note the weak mutation that does *not* work:
preferring the pre-existing value over the fetched one passes everywhere, because
the test helper hands back the same object the other mock produced, so both
branches evaluate to the same value ([G45]).

**Status:** active. Related: [G45] (a mutation only goes red where the contract
reaches it — and the note above on choosing one that diverges at all), [G50] (a
task's temporary write counts against `parallel-safe`), [G41] (test the
acceptance check before obeying it — this is that rule applied to a grep that
counts). Lintable in part: a check that every `const <service> = {` literal in a
test file exposes the same method set would close the per-file half mechanically.

---

## G58 — Regenerating a capture does not regenerate the prose around it, and the two then disagree in public

**Trigger:** running `npm run examples` (or any capture-refresh script) on a
document that pairs generated output with a hand-written narrative.

**Rule:** after regenerating, **read the prose against the new capture** and
correct every number, direction and date it asserts. The capture is refreshed by
the script; the sentences above it are not, and they are the part a reader
believes first.

**Why:** the script reports success, the diff is enormous and mechanical, and the
narrative sits outside the capture markers the script rewrites — so nothing in
the pipeline compares them. Staleness accumulates silently across releases, and
the failure is invisible in review precisely because the regenerated block is too
large to read line by line. It is also self-concealing: the freshly-dated capture
makes the stale prose look freshly checked.

**Verify:** for each generated example, extract every number in the narrative and
grep for it inside the capture block beneath. A number that appears in the prose
and nowhere in the capture is stale or was never true.

**Evidence:** 2026-08-29 (`27d1219`, issue-84 flood thresholds T7).
`examples/river-and-flood.md` opened with *"reads **1.55 ft and steady**"* and
*"rising about 9 feet over the next week to a crest of 10.5 ft around August
21"*. The capture committed beneath it **on `main`** already read `12.68 ft
↘ falling`, so the prose was stale before this plan touched the file — no release
had compared them. Regenerating for the new `### Flood Stages` sections produced
`9.54 ft ↘ falling` with the series receding to `-2.30 ft`, which would have
shipped the same contradiction under a fresh timestamp. Corrected in the same
commit.

**Second instance, 2026-09-01** (`a0faa5c`, openmeteo-nullable-scalar-types T7):
`examples/wildfire-awareness.md`'s narrative on `main` read AQI 59, UV 5.7, an
11-detection / 8-cluster Athens result and a 205 ft mixing height against the
capture committed beneath it, which read 54, 5.5, 9 / 7 and 108 ft — stale
before this plan touched the file, exactly as the river example was.
Regenerating for the retired `N/A` line would have shipped the same
contradiction under a fresh date. The Verify line was run mechanically this
time (extract every decimal in the answer blocks, grep the capture beneath):
two of six blocks were clean, four needed rewriting, and the one residual miss
was a deliberate rounding (`88 miles` for `87.9 mi`). It is cheap enough to run
on every regeneration.

**The script regenerates everything, so "only N files should change" is not an
acceptance criterion, 2026-09-08** (`2209ac6`, forecast-auto-source-contract T6).
`npm run examples` is a single full sweep, not a per-file refresh: it re-captures
all ten example files against live upstreams, so **every** file changes on every
run regardless of what the branch did. A plan predicting "the diff shows only the
two expected files" is predicting something the script cannot produce. Decide by
**structure, not by file count** — for each changed file, diff for the construct
the branch actually adds (`git diff -U0 -- <f> | grep '^+' | grep -c '<construct>'`)
and separate structural change from live drift. Here two files gained the new line
and eight were pure drift (temperatures, radar frame URLs, an alert's county list);
the eight were restored, matching the repo's targeted-refresh precedent (`a0faa5c`).
Per-file `<!-- capture-stamp -->` markers make that honest — each file states its own
capture date. **And a third instance of this entry's own trap came with it:**
`severe-weather-day.md`'s narrative was already stale against the capture committed on
`main` — 104°F against a captured 99°F, day-of-week claims naming Friday and Sunday for a
Tuesday-to-Wednesday window, and a "105 to 110" heat-index range that appeared in no alert
text — and one claim was wrong in *kind* rather than in number ("no rain in sight" against
a capture reading `Showers And Thunderstorms Likely`). Worth noting for scope: the eight
restored captures were last regenerated three minor releases earlier, at v1.25.18.

**Evidence, third instance:** 2026-11-10 (`cd0b409`, `0738b8a`, RF-26). Two scope facts
the rule needs. **A filtered run is per file, not per capture:** `npm run examples
wildfire` rewrote all five captures in `examples/wildfire-awareness.md` — the NIFC one
whose shape changed, plus air quality, two fire-weather captures and the Athens FIRMS
capture — so all five answer blocks went stale, not only the one the plan named. **A
capture restored from `main` brings its own staleness with it:** the Athens section put
back from `main` already disagreed with itself (prose: 2 detections at HIGH ALERT 24.1 km;
capture: 3 clusters, nearest 52.6 km, AWARENESS). Read restored prose against its capture
too.

**Status:** active, **third instance 2026-11-10**. Related: [G46] (a docs task writes the plan's promise, not the
code's behaviour — this is its sibling, where the docs describe an *older run* of
the code), [G11] (read the rendered output), [G29] (sweep the whole doc set).
Lintable: a check that every decimal in an example's narrative appears somewhere
in that file's capture blocks would catch this class outright.

---

## G59 — A guard whose only observable case is a *combination* of two optional inputs needs a test that supplies both

**Trigger:** adding a validity guard (`isRealValue`, a `NaN` check, a null
check) to a renderer whose output depends on two independently-optional upstream
objects — here a gauge's flood thresholds and its forecast series.

**Rule:** when a plan enumerates classes of upstream response (all thresholds /
some / none), **cross them against the other optional the renderer reads, and
write the cell that is empty.** Mutation is what finds these: a guard that no
test turns red is not covered, whatever line coverage says.

**Why:** partial coverage of a guard set reads as adequate. Three of
`deriveFloodCategory`'s four sentinel guards were pinned by the
action+minor-only fixture, so the suite looked complete; the fourth was
observable only where *both* optionals took their unusual value at once, and the
existing fixture set paired thresholds with a forecast series but never paired
*absent* thresholds with one.

**Verify:** mutate each guard individually and run the subject's suite. Any
mutation that stays green names an uncovered cell in the cross-product.

**Evidence:** 2026-08-29 (issue-84 flood thresholds, `/diff-review` MAJOR-1 and
MINOR-1; fixed in `539d31b`). Removing the `isRealValue(action)` guard left all
110 river tests green while the render put a **🟡 ACTION label on a gauge NOAA
publishes no thresholds for**, three lines below the sentence saying exactly the
opposite — a fabricated safety claim on an F1 surface. The crest path had the
same shape: `occurredTime` present but unparseable is its two-optional corner,
and dropping that guard printed `**NaN:**` with the suite still green.

**Status:** active. Related: [G54] (a short-circuited term makes everything
downstream degenerate and the block still passes), [G48] (a fixture can supply a
value the live resolver never produces), [G11] (read the rendered output).
Lintable: no — this is a mutation-testing result, not a grep.

---

## G60 — A workflow step's script is unreachable by the gate, and the obvious harness for it passes without ever running the thing under test

**Trigger:** needing to prove that a `run:` block in `.github/workflows/*.yml`
behaves — a retry loop, an exit code, a gate that must block — when there is no
`actionlint` and no `act` on this machine and `npm run build && npm test &&
npm audit` cannot see the file at all.

**Rule:** four parts, and the fourth is the one that gets skipped.

1. **Extract the script from the YAML with a parser**, not by hand:
   `yaml.safe_load(...)` then pick the step by `name` and take its `run`. A
   hand-copied or `sed`-mutated extract tests a file that will never run.
2. **Run it under `bash --noprofile --norc -e -o pipefail`** — that is the shell
   GitHub Actions gives a `run:` block on Linux. Plain `bash script.sh` has
   neither `-e` nor `pipefail` and will pass where CI fails.
3. **Parameterise the loop's constants with env defaults in the shipped file**
   (`ATTEMPTS="${NPM_VERIFY_ATTEMPTS:-40}"`), so the exercise shortens a
   ten-minute budget to four seconds **without mutating the script**. Set nothing
   in the workflow and CI still gets the defaults. This is a deliberate trade: a
   reader may reasonably ask why a constant is an env var, and the answer is that
   the alternative is testing bytes that do not ship.
4. **Stub the external binary on `PATH` and make it log every call.** The
   *success* case will pass whether or not the stub was ever consulted, because
   the real binary answers identically — a stub `npm` serving `1.25.13` and the
   real `npm` serving an already-published `1.25.13` produce the same
   `npm now serves: 1.25.13`. **The call count is the only positive control.**

**Why:** the whole reason a workflow defect survives is that nothing in the
standing gate reads the file, so the harness is the only evidence there will be
before a real release — and an assertion that passes for the wrong reason is
worse than no assertion, because it is recorded as proof. Point 4 is [G47]'s
shape moved from a measured count to an exercised code path: the observation is
real, plausible, and about something other than what you meant to test.

**Verify:** delete the stub's directory from `PATH` and re-run the *found* case.
If it still prints the found message and still passes, the harness was never
testing the stub — restore `PATH` and assert on the call log instead. Then run
the exhaustion case and check the log length equals `ATTEMPTS`.

**Evidence:** 2026-08-30 (`79ea177`, issue-90 T1). `publish.yml`'s
`Verify publication` step was rewritten to poll 40×15 s and, on exhaustion, emit
`::warning::` and **exit 0** instead of `::error::` and exit 1. Exit 0 on
exhaustion is the entire point of the change and is the one behaviour a reader
assumes rather than checks, so both exits were exercised against a stub `npm`
under `NPM_VERIFY_ATTEMPTS=4 NPM_VERIFY_INTERVAL_S=1`: found-on-call-3 exited 0
with no annotation and **3** logged calls; never-yielding exited 0 with one
`::warning::` naming the version and `registry.npmjs.org`, the same text in
`$GITHUB_STEP_SUMMARY`, and **4** logged calls. Timing confirmed the elided
trailing sleep independently — 4 attempts at 1 s took 3051 ms, three sleeps not
four. `shellcheck` 0.11.0 was clean on the extract and PyYAML parsed the
workflow; **neither is a workflow linter**, and saying so in the commit is part
of the rule.

**Status:** active. `.github/workflows/publish.yml` is due a second edit from
`plan-release-governance-gates.md`, which arms
an audit gate in the same file and will need exactly this harness to prove the
gate blocks. Related: [G47] (a control that proves the measurement
happened at all — the same failure with a count in place of a code path), [G38]
(a release check reporting a confident failure it never measured), [G4] (never
trust the status alone), [G11] (read the real output), [G46] (quote the string
the artifact emits, not the one the plan describes).

---

## G61 — Importing anything from `src/index.ts` runs `main()`, because there is no `import.meta.url` guard

**Trigger:** importing any symbol from `src/index.ts` — or from the built
`dist/index.js` — anywhere: a unit test, and equally a throwaway `node -e`
one-liner used to check what the build produced. **Since the factory split
(issue-95, 2026-09-09) nothing in the tree does this**, and there is little left
to want: `TOOL_DEFINITIONS`, the schema fragments and the dispatch now live in
`src/server/weatherServer.ts`, whose import is inert but for the analytics
singleton. See the **residue** paragraph under the Rule for the two points that
still apply to *that* import. The verification one-liner is the easy one to
forget, because it does not feel like a test; it starts a real server, opens an
MQTT subscription, and does not exit ([G37]). To inspect the built schema, spawn
the dist as a child and speak JSON-RPC to it, or read the source — never import
it into the checking process.

**Rule.** The four points below apply to an import of the **entry**,
`src/index.ts`. `src/index.ts` calls `main()` unconditionally at module scope, so the
import *is* a server start: it constructs a `StdioServerTransport`, calls
`server.connect()`, registers `SIGTERM`/`SIGINT` handlers, and — since
`ba58043` (2026-09-27) — attaches `end`/`close` listeners to **`process.stdin`
itself** and sets `server.onclose`, all wired to a coordinator that ends in
`process.exit`. Stubbing the transport does not stub those listeners: the
worker's own stdin closing would run the shutdown. Four things, all
required together:

1. `vi.mock('@modelcontextprotocol/sdk/server/stdio.js', …)` with a stub class
   exposing `start()`/`close()`/`send()`. The real transport attaches to the
   **test worker's stdin**.
2. `vi.hoisted(() => { process.env.WEATHER_LIGHTNING_PREWARM = 'false';
   process.env.ANALYTICS_ENABLED = 'false';
   process.env.ANALYTICS_SALT = '<any fixed string>'; })` — all three must be set
   *before* the static import evaluates, which is what `vi.hoisted` buys over a
   `beforeEach`. The first skips a live MQTT subscribe. The second keeps the
   analytics client off its flush timer, and it also keeps the import off the
   filesystem: `loadAnalyticsConfig()` builds the analytics singleton at module
   load and calls `getOrGenerateAnalyticsSalt()` — which writes
   `~/.weather-mcp/analytics-salt` when it is absent or empty — **only for an enabled
   `detailed` config** (since 2026-09-30). The third is a second guard: a fixed
   salt makes `getOrGenerateAnalyticsSalt()` return before any filesystem access,
   should a shell export an enabled detailed configuration past the second.
3. **Import it exactly once, statically.** Never re-import it under
   `vi.resetModules()` — that re-runs `main()` ([G21] point 3). If the same file
   also needs fresh module state, re-import the *other* module
   (`src/config/tools.js`) and leave `src/index.js` alone.
4. Assert the absence of the failure, not just the presence of the pass — but
   know which half the test file owns and which half is an acceptance check. The
   `Fatal error in main()` half needs **no assertion**: a rejecting `main()`
   reaches `main().catch` → `process.exit(1)`, and Vitest replaces `process.exit`
   in the worker, so the rejection surfaces as an unhandled error and the run
   exits 1 on its own. Never reach for a `process.stderr.write` spy to check it —
   that spy records zero calls and passes vacuously ([G34]). The
   `~/.weather-mcp/` half is checked **at acceptance**, and must be run CI-shaped
   — `HOME=$(mktemp -d) DOTENV_CONFIG_PATH=/nonexistent npx vitest run <file>` —
   because a `DOTENV_CONFIG_PATH` exported in the shell would mask the write (before 2026-11-27 the repo `.env` did, [G26], retired).

**Residue — what an import of `src/server/weatherServer.ts` needs instead.** The
factory constructs no transport, registers no signal handler and calls no
`process.exit`, so points 1 and 4's first half do not apply and neither does
`WEATHER_LIGHTNING_PREWARM` (the prewarm stayed in the entry). What survives is
point 2's **two analytics pins** and point 3. The factory imports `withAnalytics`
from `src/analytics/index.js`, which re-exports the singleton that
`loadAnalyticsConfig()` builds at module load. That function calls
`getOrGenerateAnalyticsSalt()` only for an enabled `detailed` config, so
`ANALYTICS_ENABLED='false'` alone keeps the import off the filesystem; a fixed
`ANALYTICS_SALT` makes `getOrGenerateAnalyticsSalt()` return before any filesystem
access, the second guard against a shell that exports an enabled detailed
configuration. So:
`ANALYTICS_ENABLED='false'` and `ANALYTICS_SALT='<any fixed string>'`, hoisted;
and import once, statically, never under `vi.resetModules()` — that re-runs
sixteen service constructors and their `Cache` timers ([G21] point 3).

**Why:** the import is silent when it works and confusing when it does not — a
real transport reading the worker's stdin produces a hang or a protocol error
attributed to whatever test happens to be running, not to the import. It is also
easy to conclude the module is simply untestable and to relocate the symbol
instead; that is a much larger diff than the four lines above, and unnecessary.
Everything else reached by the import is already inert: the sixteen service
constructors — which since the factory split live in `src/server/weatherServer.ts`,
reached transitively — do no I/O (`LocationStore`, still constructed by the entry,
resolves its path and touches nothing until a read or write) and `Cache` timers
already run throughout the suite.
Note that the entry's first import, `src/config/envFile.ts`, loads the file a shell-exported
`DOTENV_CONFIG_PATH` names (before 2026-11-27 it loaded the repo `.env`, [G26], retired), so nothing such a test asserts may depend on
a key or on `ENABLED_TOOLS`.

**Verify:** `tests/unit/tool-name-parity.test.ts` no longer imports the entry, so
it now verifies the **residue** rather than the four points. Since the salt gate
(2026-09-30) a default environment writes nothing even with no pins, so the probe must
supply the one configuration that does. Delete **both** `ANALYTICS_*` pins and run
`HOME=$(mktemp -d) ANALYTICS_ENABLED=true
ANALYTICS_ENDPOINT=https://analytics.example.com/v1/events ANALYTICS_LEVEL=detailed
npx vitest run tests/unit/tool-name-parity.test.ts` — the suite stays green and
`$HOME/.weather-mcp/analytics-salt` appears. Restore the `ANALYTICS_ENABLED` pin alone,
re-run in a fresh `HOME` — green, and no `.weather-mcp/`. Then `git checkout --` the
file. The pin's absence is invisible to the assertions and visible only on the
filesystem, which is the whole point. Check `.weather-mcp/` by name: `npx` itself
writes `.npm/` into the temp `HOME`, so an "is the home empty" check is always false.
**Re-run 2026-09-30** (analytics-salt-gate T3): both pins deleted → 43 passed,
`analytics-salt` mode `600`, 64 bytes, directory `700`; `ANALYTICS_ENABLED` pin
restored → 43 passed, no `.weather-mcp/`. The pre-gate recipe (delete the pins, no
enabling variables; measured 2026-09-09, 64 bytes, mode 0600) no longer writes a file
and would now pass vacuously. For the four points themselves there is
no live example left — nothing imports the entry. **To test the entry's
behaviour, spawn it instead:** `tests/integration/stdio-shutdown.test.ts`
(`4846e9e`) runs `node --import <tsx resolved via import.meta.resolve('tsx')>
src/index.ts` from a temp cwd and `HOME` with this entry's offline variables, and
is the working template. Resolve `tsx` from the test file: `--import tsx`
resolves against the child's cwd, which is deliberately outside the repo.

**Evidence:** 2026-09-01 (`a4252ca`, tool-name-single-source T3). Until that
commit **no test imported `src/index.ts` at all**, so the trap had never been
hit — the implementation plan found it by reading the module rather than by
failing, and pre-cleared the mock set. With the four points above the import is
inert: `main()` ran to completion and stderr carried no `Fatal error in main()`.
The home-directory half of that claim was wrong as first written.
`~/.weather-mcp/{locations.json,analytics-salt}` were byte-identical on the dev
machine **only because the repo `.env` was loaded** and its `ANALYTICS_ENDPOINT`
tripped the fail-safe return ahead of the salt call. Run CI-shaped — no `.env`,
temp `HOME` — the test created `analytics-salt` (64 bytes, mode 0600) on every
run until the hoisted `ANALYTICS_SALT` of point 2 landed (diff-review copilot
DR-1, 2026-09-01).

**Status:** active, **narrowed 2026-09-09** (issue-95); **point 2 wording revised 2026-10-01** (analytics-salt-empty-file — the salt file is now written when absent *or empty*; the pins and the rule are unchanged). The relocation this
entry's Status once rejected has shipped, as `src/server/weatherServer.ts` — and
the trigger it named was the wrong one. It said *revisit if a second test needs a
second symbol from this file*; what actually forced it was a second **transport**,
which needs a `Server` the caller connects. The entry is **not** retired: the rule
about the entry is still true of the entry, and it is the reason nothing may import
it. Related: [G21] (why point 3 is not optional), [G26] (retired 2026-11-27: the entry
loads only the `DOTENV_CONFIG_PATH` file, through `src/config/envFile.ts`), [G37] (a driver that constructs services and
never exits), [G31] (the new directory this created). **Revised 2026-09-30**
(analytics-salt-gate): `loadAnalyticsConfig()` now generates the salt only for an
enabled `detailed` config, so point 2, the residue and the Verify line were rewritten
— `ANALYTICS_ENABLED='false'` is now the pin that keeps the import off the
filesystem, and `ANALYTICS_SALT` is the second guard. Both pins stay in the rule.

---

## G62 — A lock written as `not.toContain(<vocabulary word>)` breaks the moment that vocabulary is rendered anywhere else in the report

**Trigger:** writing or reading a test that asserts a rung name, category word
or tier label is *absent* from rendered output as a proxy for some other
property — "no 0.0 m day is rendered" pinned as `not.toContain('Calm (glassy)')`.

**Rule:** assert the construct, not the vocabulary. The property "no zero
forecast day" is `not.toContain('0.0m (0.0ft)')`; the property "no glassy
band" is a match anchored on the line that would carry it (`Max Wave Height:
… (Calm (glassy))`). A bare negative on a word that belongs to a published
scale is a lock on the scale's *rendering footprint*, and any later feature
that prints the scale — a legend, a glossary, a key, a `Calm → Phenomenal`
range line — reddens it on a correct build. When you meet such a lock during a
plan, treat it as an F12 trip to decide, not a defect to route around.

**Why:** the proxy and the property agree only while the word has exactly one
render site. The generated marine legend (D4 of the sea-state plan) prints
every rung name in every Open-Meteo report by design, so
`tests/unit/marine-forecast.test.ts:157` went red on the first T2 gate while
the line above it — the real null-guard — stayed green. The plan had
predicted this test would become *trivially true* if the lowest rung was
renamed and accepted that; nobody predicted the legend would make it
*trivially false*. The two ways out cost different things: an unplanned lock
edit (a second F12 trip on a safety-surface plan) or a naming change whose
reasoning had to stand on its own (the merged WMO 0–1 rung became `Calm`,
which it arguably should have been anyway). Either way the run stopped.

**Verify:** `grep -rn "not.toContain('" tests/unit/ | grep -iE "calm|slight|moderate|rough|high|good|unhealthy|safe|caution|extreme"` lists every negative-vocabulary lock; each is a candidate for this trap the next time its scale gains a render site.

**Evidence:** 2026-09-01 (`df5b7a4`, marine-sea-state-taxonomy T2). The
lowest rung was named `Calm (glassy)` at T1; the legend then carried it into
every report and `marine-forecast.test.ts` reddened. Resolved by decision
(rename to `Calm`) rather than by editing the lock; the lock is byte-identical
to `main`.

**The Verify grep now returns this entry's own remedy, which is [G40]'s
2026-09-09 clause applied to it** (2026-09-17, `7c941d4`,
marine-render-parity T5). `tests/unit/marine-render-parity.test.ts` adds two
hits: a comment at `:236` explaining why a rung word is *not* used, and
`not.toContain('Calm or minimal wave activity')` at `:288`. The second is
**not** an instance of this trap — it is the exact full phrase of a retired
render line, which is the "assert the construct, not the vocabulary" form this
entry prescribes, and it cannot be reddened by the legend printing the word
`Calm`. Read the hit before classing it: the base result for this grep was one
marine hit (`marine-forecast.test.ts:157`) and it is now three, differing by
exactly this plan's own additions.

**Status:** active. **Verify line re-run 2026-09-17** (marine-render-parity T3,
before the NOAA path gained the legend): the only pre-existing marine hit was
`marine-forecast.test.ts:157`, on the Open-Meteo **forecast** path, still
trivially true since v1.25.6 — so rendering every rung name in NOAA output
reddened nothing, as the plan predicted. Related: [G41] (a check that cannot
fail / cannot pass — this is a lock that stops meaning what it says), [G29]
(correcting a published table sweeps the doc set; this entry is the test-suite
half of the same sweep), [G40] (a grep that stops proving its claim because of
your own work), [G96] (the construct assertion that is satisfied by the wrong
part of the string — the other way a precise-looking lock tests nothing).
Partly lintable — the Verify grep enumerates candidates; only a human knows
which are proxies.

---

## G63 — Deriving a union type from a table turns every consumer's stale literal comparison into `TS2367` in the same build, one task early

**Trigger:** a plan that introduces a single-source table and derives a union
from it (`SEA_STATE_SCALE` → `SeaStateLevel`, `TOOL_NAMES` → `ToolName`) and
sequences "type the field as the union" in one task and "replace the consumer's
comparisons" in a later one.

**Rule:** the task that narrows the type owns every site that compares the
field against a literal, or the plan sequences the two edits into one commit.
Grep for `=== '` on the field's name before writing the task graph: each hit
is a `TS2367 This comparison appears to be unintentional because the types …
have no overlap` the moment the union lands, and the earlier task cannot
build green without it. This is D2's guarantee doing its job on the first
build rather than a defect — but a task whose acceptance is "0 errors" with
the consumer file untouched is unsatisfiable as written.

**Why:** the exhaustiveness guarantee is symmetric. It fails a *missing* case
(a rung without a tier) and it equally fails an *impossible* case (a
comparison against a value the union no longer contains), and the second one
lives in files the type-introducing task was told not to touch. The marine
plan's T1 was "the table, and everything that derives from it"; T2 was
"render from the table". The handler's `safety.level === 'Calm'` ternary
was T2's to replace, and it was T1's build that broke.

**Verify:** on a branch with the table in place, revert the handler's marker
call to the old ternary and run `npx tsc --noEmit` — two `TS2367` errors at
the `'Calm'` and `'Very Rough'` arms.

**Evidence:** 2026-09-01 (`3a9d230`, marine-sea-state-taxonomy T1). Build
after T1's table edit alone: `src/handlers/marineConditionsHandler.ts(262,23):
error TS2367` and `(265,23)`. The one-line ternary swap moved from T2 into
T1's commit, noted in the commit body.

**Status:** active. Lintable at plan-authoring time — a task list that narrows
a field's type in file A while a later task edits `=== '` sites on that field
in file B is a mechanical grep. Related: [G1] (read the build's own output —
this is the build succeeding at its job), [G51] (widening a type does not make
a value reachable; this is the mirror, narrowing making a comparison
impossible).

## G65 — The mutation set comes from the design's *rejected alternatives*, so a clause the design settled below its decision boundary gets no mutation row and no lock

**Trigger:** building the mutation table for a plan whose design plan declares a
**decision boundary** — "this plan settles that the line exists, where it sits
and what it must contain; the exact sentence is the builder's" — and whose
implementation plan then writes the exact sentence out in a "the copy, settled
here" section.

**Rule:** the mutation set is [G32]'s (every rejected implementation) **plus one
row per number or sub-clause the implementation plan settled below the design's
decision boundary**. Those clauses have no rejected alternative to mutate to, so
[G32]'s procedure — grep the design for `**Rejected:` — cannot generate a row for
them, and a `toContain` prefix that stops before the clause locks nothing after
the truncation point. Pin such a line **whole**, not to a prefix.

**Why:** the two mechanisms fail in the same place and neither notices. The
design rejected three ways to count *delivered days* (distinct calendar dates,
`periods.length / 2`, a hard-coded 7), so the mutation table had seven rows and
every one went red. But the hourly line's **middle clause** — `showing
${periods.length} of the ${days * 24} hours requested` — was settled one level
down, in the implementation plan's copy section: the *shown* count, which the
display cap may have bounded, against the *asked* count. No design alternative
existed for it, so no mutation row covered it; and the test contract asserted
only as far as `…of hourly forecast; showing `. Swapping `periods.length` for
`deliveredHours` there — rendering `showing 156 of the 168 hours requested` at
`detail="standard"`, where 48 hours were actually shown — passed **all eight
contracts** on a fully mutation-checked, live-verified branch. The wrong number
is beside the right one in the same sentence, which is exactly the internally
contradictory rendering [G11] exists for.

The prefix assertion is what makes it invisible rather than merely uncovered: it
reads as a lock on the line and is a lock on the line's opening. A plan that
prescribes the sentence and a test that pins its first half look like belt and
braces and are one belt.

**Verify:** for every contract asserting a rendered line, check the assertion
reaches the line's **end** — the closing `.*` or the final token — and not merely
a distinctive prefix. Then, for each interpolated expression in that line, mutate
it to the nearest in-scope variable of the same type and confirm a contract goes
red. `${periods.length}` beside an in-scope `deliveredHours` is the shape.

**Evidence:** 2026-09-02 (`d65ef25`, noaa-forecast-horizon-disclosure T2). Found
by the orchestrator reading the returned test file against the implementation
plan's copy section, **after** the subagent's seven-row mutation table had come
back fully red and been reported as complete. Contracts 5 and 6 were tightened to
pin the line whole (`showing 24 / 48 / 156 of the 168 hours requested`), and the
new mutation then reddened exactly those two.

**Second instance, 2026-09-02** (diff-review copilot F2 → triage `fix now`): the
same shape one level lower — a lock that stops short on the *boundary* rather
than on the *clause*. The hourly guard `deliveredHours < days * 24` had its
`<` → `<=` mutation stay green, because no fixture sat on the equality: F-H is
156 hours at `days` 6 and 7, F-H2 is 150 at `days` 7, all strictly off the
boundary. The daily guard's boundary *was* covered (F-A, 7 daytime periods at
`days` 7), so the two guards were locked asymmetrically and only the daily
mutation went red. A `<=` regression would have rendered `showing 48 of the 144
hours requested` over a response delivering all 144 — a false shortfall
disclosure, [G11] again. Fixed by F-H3 (144 hours at `days` 6, all three detail
levels, asserting no `*NOAA publishes ` and the *un*-reworded cap remedy); the
`<=` mutation then reddened F-H3 and nothing else, which is the proof the older
fixtures were degenerate along that axis. **The generalisation:** a comparison
operator's mutation set needs a fixture *on* the boundary, not merely either
side of it, and having one on one guard says nothing about its twin.

**Third instance, 2026-09-24** (`3c6e768`, analytics-endpoint-hardening T1): **Vitest's
`toThrow('<string>')` is itself a substring match**, so a row written with the *full*
message still pins nothing after it — `toThrow('Invalid X: bad')` passes against
`'Invalid X: bad, and more'`. The plan asked for every message "whole, with
`toThrow('<the full string>')`", and the returned file did exactly that and was a
prefix lock on all thirteen rows. Pin with an anchored, escaped regex
(`toThrow(/^…$/)`, via a small `exactly()` helper in the test file) and pin a
logged line with `toBe` on the whole argument, not `toContain`. Same trap one layer
down: the assertion *reads* as whole and the matcher is not.

**Status:** active. Related: [G32] (the rejected-alternative set — this entry is
the gap *beside* it, for behaviour the design deliberately did not settle),
[G45] (a mutation that cannot reach its layer; here it reaches the layer and no
assertion looks at the bytes it changed), [G13] (a fixture that cannot
discriminate — here the fixture can and the assertion does not), [G11] (a number
contradicting the words beside it). Partly lintable — "a `toContain` on a
rendered line that stops before the line's terminator" is a mechanical grep once
the terminator convention is fixed; deciding which prefixes are deliberate is not.

---

## G66 — `npm audit fix` reports "fix available" and then changes nothing, because the fixed version is inside npm's `min-release-age` cooldown

**Trigger:** clearing an `npm audit` advisory during a release pre-flight — most
sharply when a diff-triage deferred one here with "try `npm audit fix`, confirm
the lockfile change, land it as `chore:`".

**Rule:** `npm audit fix` making **no change to `package-lock.json`** is not
evidence that no fix exists. Before concluding anything, read the fixed version's
publish date against the cooldown:

```bash
npm config get min-release-age          # 7 on this machine
npm view <pkg> time | tail -3           # when the patched version was published
```

A patched version younger than that window is invisible to resolution, so `npm
audit fix` runs, prints the same advisory it started with, exits 1, and leaves the
tree byte-identical. Nothing in its output mentions the cooldown. **Record the
advisory as accepted with the date the cooldown clears** and take the bump in a
later `chore:` commit; do **not** reach for `--min-release-age=0`, which switches
off the guard that exists to catch a freshly published compromised package — the
exact risk profile of a package three days old.

**Why:** observed cutting v1.25.18 on 2026-09-02. `npm audit` reported one
moderate in `qs` 6.15.3 (GHSA-x5fp-wj9c-mxmx, GHSA-4mjr-xmp4-gh2g) reached as
`@modelcontextprotocol/sdk` → `express@5.2.1` → `body-parser@2.3.0`, and said
`fix available via npm audit fix`. The fix genuinely existed and genuinely
satisfied every range in the chain — `express` wants `qs ^6.14.0`, `body-parser`
wants `^6.15.2`, and `qs@6.16.0` satisfies both — but it was published
2026-08-29T23:50Z, 3.5 days before the release, against `min-release-age = 7`.
`npm audit fix --package-lock-only` therefore produced an empty `git diff
package-lock.json`. The failure reads exactly like an unfixable transitive pin,
which invites the two wrong reactions: forcing a resolution override into
`package.json`, or forcing the cooldown off.

This is the same shape as the retired [G55]'s disproven half, and the distinction
is the point: `min-release-age` gates **install and pack resolution, not `view`**.
`npm view qs versions` lists 6.16.0 while `npm audit fix` will not install it, so
the registry read and the resolver disagree by design, and a session that checks
only one of them concludes the wrong thing. [G51]-family — a filtered read
reported as an absence — except that here it is a filtered *resolution* reported
as "no fix possible".

The second half of the rule is the one that matters at release time: an advisory
knowingly carried needs a **written disposition in the release notes**, not a note
in a terminal. v1.25.18 carries a `### Security` bullet naming the advisory, the
dependency path, why it is unreachable (the server constructs
`StdioServerTransport` and nothing under `src/` imports express, so `qs` is never
loaded), and the date the bump becomes possible. Reachability is checked, not
asserted: `grep -rn 'StreamableHTTP\|express\|SSEServerTransport' src/` returning
only prose hits is the evidence.

**Verify:** whenever `npm audit fix` leaves the lockfile unchanged, print
`npm config get min-release-age` and the patched version's publish time in the
same breath. If the gap explains it, the disposition is "accepted until
<date>" in the release notes plus a follow-up `chore:` — not a resolution
override, and not silence.

**Superseded evidence (2026-10-19, remote-http-transport `6a20f73`):** the reachability
argument above is now **per entry**. `weather-mcp-http` (`src/http.ts`) runs express, the SDK's
Streamable HTTP transport and jose on every request, so the `grep -rn 'StreamableHTTP\|express'
src/` check is no longer "prose hits only". For an advisory in that subtree, say it is
unreachable from `weather-mcp` (stdio: `src/index.ts`'s import graph) and **reachable** from
`weather-mcp-http` — `SECURITY.md` *Which advisories are reachable* is the standing text.

**Extended 2026-12-02 (noaa-reject-metno-route, `2ef5b9d`): the opposite failure — `npm audit fix`
changes too much.** A new high advisory on `ws` 8.21.0 (through `mqtt`) turned the baseline gate red
on `main` between releases. Here the fixed `ws` 8.23.0 was outside the cooldown, so `npm audit fix`
did change the lockfile, but it also moved the unrelated dev eslint tree (≈330 lockfile lines). For
one transitive package, `npm update <pkg> --package-lock-only` moves that package alone (6 lines,
inside the parent's range). Then confirm both `npm audit --audit-level=high` and the publish form
`npm audit --omit=dev --audit-level=high` exit 0. Precedent for landing it: a lockfile-only
`security:` commit on the feature branch plus a CHANGELOG `### Security` line (`60d41d6` cross-spawn).

---

## G67 — A fixture captured from a live feed expires, because the consumer under test has a recency guard

**Trigger:** capturing a real upstream response into `tests/fixtures/` when any
code path that reads it rejects or re-labels data by **age** — a staleness
cutoff, an "observed N minutes ago" line, a freshest-wins selector, a
not-current sentinel.

**Rule:** freeze the clock. Pin `vi.setSystemTime` to a moment just after the
timestamps inside the fixture, in the same file that loads it. The fixture's own
`dateTime` values are now part of its contract, so say in a comment which
timestamp the frozen clock is anchored to.

**Why:** the two halves of the practice fight each other. This repo captures
fixtures from real responses **on purpose** — the whole point of
`ea-station-L2402.json` is that the `string | object` shape trap is real and not
imagined — but a captured response carries the capture moment inside it. A
6-hour staleness cutoff plus a fixture stamped at capture time yields a test
that is green on the day it is written, green all through the review, and red
forever after, with a failure message about river levels that says nothing about
clocks. Nobody is watching the suite six hours later, so it lands.

The trap scales with how *good* the fixture is: the more faithfully a capture
reproduces a live response, the more live state it smuggles in.

**Verify:** two acceptable fixes, and the check must allow both — freeze the
clock (`setSystemTime`) **or** inject one (pass an explicit `now` into the pure
function, which is the better shape where the signature allows it):

```bash
grep -rl 'tests/fixtures' tests/unit \
  | xargs grep -LE 'setSystemTime|new Date\(' \
  | xargs -r grep -lE 'dateTime|validTime|observedAt'
```

Then confirm by hand that each hit actually exercises an age-sensitive path —
a fixture consumer that reads no timestamp needs neither fix. Run 2026-09-02
over the whole suite: **no outstanding instances.** `ea-gauges.test.ts` injects
`now` explicitly, and `nwps-gauge-shape.test.ts` contains no timestamp at all.

**Evidence:** 2026-09-02 (`fdc35ed`, UK EA gauges T8). `ea-station-L2402.json`
carries two readings stamped `2026-09-02T19:15:00Z`, and `selectStageMeasure`
rejects anything older than 6 hours (`EA_STAGE_STALE_CUTOFF_MINUTES = 360`).
Caught during the task, not after, and fixed by pinning the clock to
`2026-09-02T19:20:00Z`. Had it shipped, the file would have started failing the
same evening.

**A replay outside Vitest needs the service's own `now`** (2026-12-24, alert-safety-leftovers), set inside the life of the documents: on the default clock
the five recorded SMN warnings are expired, and the answer looks right and is empty.

**Status:** active. Lint candidate — a rule flagging a `tests/fixtures` read in a
file that neither calls `setSystemTime` nor injects a clock. Related: [G48] (the
other way a fixture describes a world that does not exist).

---

## G68 — A safety refusal inside a pure function is only real if the render site honours it

**Trigger:** a pure helper returns `null`/`undefined` to mean **"this comparison
would be unsafe"** rather than "no data", and the caller renders the inputs that
comparison was about.

**Rule:** gate the **whole block** on the refusal, not just the sentence the
helper would have produced. If the function declines to compare A against B,
the renderer must not print B beside A either. Find every render site of every
guard, not just the guard.

**Why:** refusing to state a conclusion while still printing both operands does
not withhold the conclusion — it delegates it. The reader is less equipped to
make the comparison than the code was, and has none of the context that made it
unsafe, so the refusal actively misleads: the numbers look adjacent *because*
they are meant to be compared, and the missing verdict reads as "unremarkable"
rather than "not applicable".

It also passes every test. The helper's own unit tests assert it returns `null`
and are green; the handler's tests assert the verdict line is absent and are
green; and the defect lives entirely in the two lines that are still printed.

**Verify:** for each pure guard returning a refusal, grep its call sites and
check what else is emitted inside the same `if`. The block should be all-or-
nothing.

**Evidence:** 2026-09-02 (`735fe81`, UK EA gauges T7). `bandRiverLevel` refuses
to band a measure whose qualifier is not `Stage`, because `stageScale` describes
the station's Stage measure — banding the River Tweed at Berwick's `Tidal Level`
reading against it renders a false "above typical range" on a river-safety
surface. The refusal worked. The renderer printed the typical range anyway, so a
`4.09 ft` level sat directly above a range it does not belong to, with no verdict
between them. Found by reading live output at a 5 km radius around Berwick;
no assertion could have reached it. Fixed by gating the range on the band.

**Status:** active. Related: [G11] (reading the output is what exposes it),
[G8] (a defensive limit producing a misleading render), [G53].

---

## G69 — Band after the unit conversion, because a rendered threshold is a display value too

**Trigger:** comparing a value against a threshold when **either** is converted
before it is printed — metres to feet, °C to °F, m³/s to ft³/s — and both the
value and the threshold appear in the output.

**Rule:** convert first, round second, compare third, using the caller's own
unit preferences for all three numbers. Pass `prefs` into the band function
rather than banding in storage units and rendering in display units.

**Why:** `displayValue`'s existing discipline says to band on the number the
reader sees, and it is easy to satisfy that for the *reading* while leaving the
*threshold* raw — the threshold feels like upstream metadata rather than
rendered output, and rounding it feels like corrupting a published figure. But
the moment the renderer prints the range, the range is a display value as well,
and a conversion between storage and display collapses pairs that were distinct
in storage. A level of `2.2475 m` against a `typicalRangeHigh` of `2.247 m`
prints as `7.37 ft` and `7.37 ft` under imperial and `2.25 m` and `2.25 m` under
metric, while a raw comparison says *above the published typical range* — a
contradiction directly under two identical numbers, in **both** unit systems.

The single-unit case hides this: as long as nothing is converted, banding on the
stored value and rounding only for display usually agree, so the habit survives
until a converting path arrives.

**Verify:** for each band/threshold pair, check whether the renderer prints the
threshold. If it does, confirm the band function receives the same `prefs` the
renderer uses. `bandRiverLevel` in `src/utils/eaGauges.ts` is the reference
shape; its lock is the display-space test in `tests/unit/ea-gauges.test.ts`.

**Evidence:** 2026-09-02 (`00953cf`, UK EA gauges T3), caught in orchestrator
review of the returned diff rather than by a test — the sub-agent's reasoning
("rounding them would move the published range") is correct in isolation and
wrong once the range is rendered.

**Status:** active. Related: [G36] (the binary-halves trap on the same seam),
[G11], and `src/utils/displayBanding.ts`'s own doc comment, which this extends
rather than contradicts.

---

## G70 — A mock applied to the wrong seam is inert, so the test silently becomes a live-network test that passes while the network is fast

**Trigger:** `vi.spyOn(service as any, '<privateMethod>')` where the method under
test reaches the network by some *other* route — `this.client.get`, a second
axios instance, a module-level helper — rather than through the mocked one.

**Rule:** mock the seam the method under test actually calls, and make the mock
supply the shape that method **inspects**, not the shape a neighbouring method
returns. Confirm by mutation: break the branch the test names and check it goes
red. A status test that cannot go red when the status flips is testing the
network, not the code.

**Why:** an inert mock fails open. Nothing errors, nothing warns, the spy
records zero calls that nobody asserts on, and the real request underneath
usually succeeds — so the test is green for years. What it is actually
measuring is round-trip latency against the test timeout, so it converts into
an intermittent failure the first time the network, the machine, or a parallel
suite is slow, and the failure message names the timeout rather than the mock.
The wrong-seam mock also means the branch the test claims to cover has never
been executed once.

The tell is a `vi.spyOn` on a private method whose name does not appear in the
method under test. Grep it before trusting the mock.

**Verify:** for each `vi.spyOn(x as any, 'm')`, grep the method under test for
`m`; if it does not call it, the mock is inert. **Match the generic form** —
these methods are called as `this.makeRequest<T>(...)`, so a `this\.m\(`
pattern reports zero call sites for a method with five, and the sweep looks
alarming for the wrong reason. Use `this\.m[<(]`. Run 2026-09-02 across
`tests/`: the four spied methods (`makeRequest`, `makeRequestToEnsemble`,
`makeRequestToFlood`, `makeRequestToForecast`) all have real call sites. The
three `checkServiceStatus` tests that mocked `client.get` were removed on
2026-09-25 (see the interceptor twin below). Mechanically checkable, so a strong
lint candidate.

**Evidence:** 2026-09-02 (`f9f6771`). Two tests in
`tests/integration/error-recovery.test.ts` mocked `makeRequest` while
`OpenMeteoService.checkServiceStatus` calls `this.client.get('/archive', …)`
directly, so both made a real archive-API call inside a 5-second test timeout.
They failed identically on `main` and on the feature branch while the live API
was demonstrably healthy — HTTP 200 in ~0.45 s on three consecutive probes, and
`checkServiceStatus()` itself returning `operational: true` in 474 ms. **The
answer was already written in the file:** the passing sibling test sitting
between the two failures carried the comment *"Mock the client.get method (not
makeRequest) since checkServiceStatus uses it directly"* — someone hit this
once, fixed the one test in front of them, and left its neighbours alone.

**The return-value twin, 2026-09-03** (`5bded01`, critical-alert-banner T5). The seam can be
right and the mock still inert, when the mock **ignores the parameter under test**. The summary's
job is to render the banner exactly once, so its lock is a count of occurrences, and the
mutation that must redden it is threading the flag down into a sub-handler. The sub-handlers were
mocked at the correct module seam — but with `mockResolvedValue`, a fixed string. Threading the
flag therefore changed *nothing observable*: the count stayed 1, the mutation stayed green, and
the effect-level assertion the whole task exists for was unfalsifiable. Only the argument-count
tests beside it went red. Fixed by making each mock honour the flag the way the real handler does
(`args[8]`/`args[7]` → prepend the banner); both leak mutations then redden the count itself.
**A mock's return value is part of the seam.** If the thing under test can vary an input to the
mock, the mock must vary its output accordingly, or every assertion downstream of it is a
tautology.

**The interceptor twin, 2026-09-25** (`4573e01`, `7c75d8a`, service-status-probe-outcomes). A
`vi.spyOn(client, 'get')` is the wrong seam for any client that carries a response
interceptor: the spy returns **before** the interceptor runs, so the code under test sees a raw
value it can never see in production. The `checkServiceStatus` probes read `.response` and
`.code` in a `catch` that ran after `handleError` had rewritten every axios error as an
`ApiError`; the spy handed them a raw `{ code: 'ECONNREFUSED' }` and made the dead branches look
alive for months. **Stub the adapter instead, and make the stub call axios's own `settle`**
(`import settle from 'axios/unsafe/core/settle.js'`): the built-in adapters use `settle` to apply
`validateStatus`, so a custom adapter that resolves a response object directly bypasses it and a
test of a `validateStatus` change passes with or without the change. Prove the seam first with a
positive control (a direct `client.get` against a stubbed 503 rejects with
`ServiceUnavailableError`). Give every error answer a body (`data: {}`): `NOAAService.handleError`
reads `data.detail` on a 404 unconditionally, so a body-less stub throws `TypeError` and the
control fails for the wrong reason.

**Unit files now fail loud, 2026-09-29** (`097a701`, offline-unit-tests T2). The `unit` Vitest
project loads `tests/setup/no-network.ts`, which fails every `net.Socket` connect with `EUNITNET`.
An inert mock in a `tests/unit/` file therefore no longer passes on a fast network: the request it
failed to intercept rejects with `unit tests must not open network connections`. **Read that
message as this entry's symptom**, not as a flaky guard. The silent failure mode survives only
in `tests/integration/`, which the guard deliberately does not reach.

**Status:** active, **extended 2026-09-03, 2026-09-25 and 2026-09-29**. Lint candidate (see Verify). Related: [G45] (the mutation
check that exposes it), [G21] (the other way a mock is not the thing you think
it is), [G13] (a fixture that cannot discriminate — this is its mock-shaped
sibling), and the project's determinism rule — anything mockable is mocked.

---

## G72 — An upstream can answer 200 with well-formed, correctly-shaped content it has stopped updating, and every check this project runs will pass

**Trigger:** adopting an upstream endpoint as a live source, or re-probing one a
plan already named — especially one an earlier plan, a roadmap line, or a
deferral note said was the right endpoint.

**Rule:** **sweep the whole key space, not a sample, and compare against a
sibling endpoint on the same host as a positive control.** `last-modified` from
the origin with a cache-buster is the cheap version:

**But check the cache-buster does not suppress the header you came to read** —
on some hosts it does, and then the check reports the failure it was built to
detect. `api.met.no` sends `last-modified` on a plain request and **omits it
entirely** when an unknown query parameter is appended, so the `?cb=$RANDOM`
form below reads `<none>` at every key and looks exactly like a frozen feed.
Take one reading with the buster and one without before trusting either: if
they disagree about whether the header exists at all, the buster is the
variable, not the upstream. Where the buster has to be dropped, the sibling
control carries the whole check, so it stops being optional.

```bash
curl -s -I "https://host/path/<key>.json?cb=$RANDOM" | grep -i '^last-modified'
```

Run it for **every** key, not two, and run it once for a sibling endpoint you
expect to be current. A stale reading on one key is ambiguous; a stale reading
on every key beside a current sibling is conclusive. Rule out the benign
readings explicitly — a CDN serving from cache reads the same as an origin that
has stopped, which is why the cache-buster and the `x-cache` header matter.

**Why:** this is invisible to everything else. The response is HTTP 200. It
parses. Its shape is exactly what the documentation says. A schema check passes,
a null-guard passes, a type narrows cleanly, and a unit suite that mocks the
transport cannot see it at all. [G47] is the fast sibling — a rate-limited
upstream returning a legitimate-looking zero — and its control is a
known-non-zero count in the same batch. This one is slower and its control is
different: the count is fine, the *shape* is fine, and only the **clock**
disagrees. Nothing in a gate reads a clock.

The consequence on safety data is the project's worst output. A frozen warning
endpoint renders as "no warnings in force", which is a fabricated all-clear
assembled from a source that stopped talking months ago.

**Verify:** sweep all keys and one sibling:

```bash
for o in $(all keys); do curl -s -I "https://www.jma.go.jp/bosai/warning/data/warning/${o}.json?cb=$RANDOM" \
  | grep -i '^last-modified'; done
curl -s -I "https://www.jma.go.jp/bosai/forecast/data/overview_forecast/130000.json?cb=$RANDOM" | grep -i '^last-modified'
```

**Evidence:** 2026-09-03, JMA. `bosai/warning/data/warning/<office>.json` is the
endpoint the international-coverage roadmap, the v1.24.0 Japan deferral and two
earlier design notes all named, and **three separate probes across two sessions
accepted it** — it answers 200 and parses cleanly. A sweep of all **58** offices
found none updated since May 2026 (17 at 28 May, 24 at 27 May, 9 at 26 May, 8
between 21–25 May); the aggregate `warning/data/warning/map.json` was frozen at
28 May too. A cache-busted request returned the same `last-modified` from
AmazonS3/CloudFront with `x-cache: RefreshHit`, ruling out a stale cache, and
the sibling `forecast/data/overview_forecast/130000.json` on the same host was
current. Japan was not quiet: over the same seven days the official XML feed
carried **6,734 warning bulletins**. Re-verified during `/run-plan` T13 —
6 of 6 sampled offices still reported 26–28 May while the sibling reported that
day. The feature was rebuilt against `data.jma.go.jp/developer/xml/feed/` and
ships a per-request cross-check, because a check that the answer actually covers
the point asked about is the only mechanism that catches this class in the
field.

**Evidence, second instance:** 2026-11-10, NASA FIRMS, found during RF-26 live
verification. `VIIRS_SNPP_NRT` returned **0 rows worldwide** for 1, 3 and 5 days, and
the keyless `SUOMI_VIIRS_C2_*_24h.csv` answered HTTP 200 with a header and no rows.
Meanwhile the sibling product `VIIRS_NOAA20_NRT` returned **60,042** rows for one day.
`src/services/firms.ts` reads SNPP only, so every FIRMS report printed "no detections".
The not-an-all-clear caveat held, so nothing fabricated an all-clear, but no test,
gate or probe flagged it. Only a sibling product exposed the outage. Here the control
is a sibling **product** on the same API; for JMA it was a sibling endpoint. Filed as a
ROADMAP Hardening row.

**In-field check, shipped:** 2026-11-24, firms-satellite-products (`b6f59f7`). Every FIRMS call
now judges each product by the clock — the flat file's `Last-Modified` keyless,
`data_availability`'s `max_date` keyed — and names and excludes a stale one
(`src/utils/firmsProducts.ts`); `tests/live/firms-product-freshness.test.ts` is the per-release
control, with a MODIS sibling. The design measured the dead-vs-quiet case that rules out a row
count: live NOAA-21 returned **0** rows for Alaska while current. On this host the cache-buster
did **not** suppress `last-modified`. Verify re-run 2026-11-24 05:21 UTC: NOAA-20, NOAA-21 and
the MODIS sibling current; SNPP still 12 Nov.

**The keyless clock can lie, third instance:** 2026-12-21, NOAA-20 outage. NASA kept re-saving every
NOAA-20 `_24h` file hourly with a header and no rows, so `Last-Modified` stayed current and the keyless
answer listed NOAA-20 as checked; keyed `max_date` (2026-12-19) caught it. A row count alone still
cannot decide (both satellites' Alaska files were empty that day), so the second keyless signal is the
product's `Global` file: a working satellite always has rows somewhere. `hasGlobalDetections`
(`src/services/firms.ts`) reads its first 1 KB only when the regional file is empty, and fails open
(firms-empty-file-freshness, `73ccd24f`). `tests/live/firms-path-agreement.test.ts` checks the keyed and
keyless paths agree.

**Status:** active. Related: [G47] (the fast sibling — a throttled upstream
returning a plausible zero; same "well-formed body, wrong answer" family, but
its control is a count and this one's is a clock), [G4] (never trust the HTTP
200 alone), [G11] (read the real thing), [G46] (do not inherit a plan's claim
about an upstream — re-probe it). Partly lintable: a sweep helper that refuses
to report unless a named sibling control is current would close it mechanically.

**Extension (2026-12-03, national-cap-mexico, `ae5c61c`; plan-review codex R3):** an index read through a
*fail-open* age window (entries with a missing or unreadable stamp are kept) cannot prove freshness by being
non-empty: one undated entry passes, and a quiet week empties a live feed. Freshness is the newest entry stamp that
*parses*, with its age and the count of unknown stamps beside it; a gap is "freshness unconfirmed", never a
failure. A per-request top-level Atom `<updated>` (SMN-CONAGUA) and an absent `Last-Modified` carry no signal.
`tests/live/national-cap-alerts.test.ts` logs it this way.


**Extension, 2026-12-03 (national-cap-brazil, plan review codex R3):** a non-empty *windowed* index is not
evidence of freshness either. The age window keeps an item whose stamp is missing or unreadable (fail-open, so a
missing stamp never hides a warning), so a window can hold only undated items while the feed is frozen. And a stamp
can be ahead of the clock: INMET's item `pubDate` is the CAP onset, so the newest stamp is often a future one. A
freshness check reads the newest *parseable* stamp, counts the unknown ones, treats a future onset as fresh, and
logs "freshness unconfirmed" when none parses — it never asserts (`tests/live/national-cap-alerts.test.ts`).
---

**Evidence, third instance — imagery (2026-12-06, composite-outline-layer, `8e102a9c`):** GIBS
`Reference_Features_15m` (the composite outline layer) answered every tile 200 with a 334-byte fully
transparent PNG, so every composite blended nothing and still said "with coastlines and borders". The
imagery form of this trap: a decorative layer cannot be checked by status or byte size alone (a genuine
tile wholly inside one state is also 334 bytes — Phoenix `7/51/24` on both `Reference_Features` and
the `Coastlines` control), so the sibling-layer control is what separates "blank layer" from "nothing
here". The shipped in-field check is a pixel test on the cropped window (`hasVisiblePixels`,
`src/utils/composite.ts`), and the claim follows it (`e36b4837`, `8312e0fe`).

## G73 — The docs task runs before the diff-review fixes land, so the shipped docs describe the pre-fix behaviour and no gate reads prose

**Trigger:** a `/run-plan` whose docs task committed before `/diff-review`, and
whose triage then landed a **fix-now** that changed a *rendered* behaviour —
a new output state, a changed branch condition, a widened or narrowed guard.

**Rule:** at `/release` step 4b, walk the fix commits that landed **after** the
docs commit and check each one against the user doc for its area. Get the
boundary from git, not from memory:

```bash
DOCS=$(git log --format=%H --diff-filter=M -1 <last-release-tag>..HEAD -- docs/ README.md)
git log --oneline "$DOCS"..HEAD --  src/
```

Anything in that list that changed what the tool *renders* is a docs candidate.

**Why:** the pipeline's order guarantees it. The docs task is inside
`/run-plan`; `/diff-review` runs after `/run-plan` finishes; its fixes commit
onto the same branch with the gate re-run — and the gate is build, tests and
`check-doc-versions.sh`. All three pass. `check-doc-versions.sh` reads
**version strings, tool counts and test counts**; it has no opinion about
whether a sentence of prose is still true, and there is no check anywhere that
does. The diff review reads the diff against the plan's contracts, not against
the docs. So a behavioural fix landing after the docs commit is structurally
invisible until a human reads the page.

Observed in v1.27.0: `e29dc82` added a **fifth** Japanese not-an-all-clear
state — a caveat already casting doubt on the feed turns an empty area into
*unconfirmed* rather than clear — three commits after `9515bcd` wrote
`docs/TOOLS.md`. The page shipped naming **three** of five, on the alerts
surface, through a green gate, a three-leg diff review and a full test drive.
Caught only by `/release` step 4b's per-bullet docs walk.

The same shape hits the architecture map, and worse, because it has no
changelog bullet to hang off: `CLAUDE.md` still described the alerts cascade as
`… national CAP IN-PH-ID / Google fallback` after a whole branch was inserted
ahead of Google. Related: [G31] (a new module under `src/` has no changelog
bullet, so the architecture map must be named explicitly), [G35] (the release
tooling passes its own check over text nothing read).

**Verify:** the boundary command above lists a non-empty set on any branch whose
review landed a render fix, and each entry resolves to a doc page or an explicit
"none".

---

## G74 — An item can hold more than one row in the roadmap, and only one of them gets amended

**Trigger:** `/release` step 8, or any read of `<roadmap>` status — especially
for an item that was slotted, then **corrected** (weight, base, or route) in a
later pass. The correction edits one row; a second row for the same item keeps
the superseded text and the old status marker.

**Rule:** before ticking a shipped item, count its rows. Match on the item's
title, not on the plan-doc link — a stale row may point at the same plan:

```bash
grep -c '<item title>' <roadmap>          # expect 1 detail row + 1 run-order row
grep -n 'plan-<name>.md' <roadmap>
```

Tick, strike and re-point **every** hit. Where a duplicate is the superseded
copy, strike it and say so in place rather than deleting it — the double-entry
is itself the finding, and deleting the row deletes the evidence that status
was readable two ways.

**Why:** the roadmap is the single source of truth for feature-idea status, and
that only holds if an item has one row. Observed in v1.27.1: *Two JMA service
residuals from the japan-alerts diff review* was written into **Hardening &
fixes twice on 2026-09-03** — once when `/prioritize` slotted it, and the copy
that `/quick-fix` later amended when it refused both items and moved the weight
`quick-fix → standard` and the base `feat/japan-alerts@841f206 → main`. Only the
amended copy carried the correction. For the rest of that day the file answered
the same question two ways: one row said `standard`/`main`, the other said
`quick-fix`/a branch that had already merged. Both said 📝 **planned** after the
work shipped, until `/release` step 8 struck them.

Nothing in the pipeline can catch this. `backlog-collide.sh` reads the plan
files, not the roadmap's row count; `check-doc-versions.sh` never opens
`<roadmap>` — it lives in the internal repo; and `/prioritize`'s legality check
reads rows as the population it is checking, so a duplicated row is two
population members, not an error. A status query that happens to land on the
stale copy is wrong with no signal that it is.

Related: [G35] (the release tooling passes its own check over text nothing
read), [G73] (a doc that describes the pre-fix behaviour through a green gate).
The family is the same: a written claim that no gate reads.

**Also surfaced in the same release, not filed separately:** `/run-plan`
archived the whole plan set but left the design plan stamped `Status: SETTLED`
rather than `IMPLEMENTED`. `/release` step 8 asks for exactly that confirmation,
which is what caught it — the stamp is the archive's only marker of a plan that
actually shipped, and an archived `SETTLED` plan is indistinguishable from one
promoted and then abandoned.

**Verify:** `grep -c` on a shipped item's title in `<roadmap>` returns the
expected row count, and every returned row carries the same status marker.

---

## G75 — ICU puts a narrow no-break space before AM/PM in some zones and an ordinary space in others, from the same call

**Trigger:** rendering a time through `src/utils/timezone.ts` (or any
`toLocaleString`/Luxon format carrying an AM/PM marker) and then asserting on,
grepping, diffing, or byte-comparing the result.

**Rule:** normalise the separator before the string reaches an assertion or a
committed output. `formatExpiry` in `src/utils/criticalAlert.ts` does
`.replace(/[\u202F\u00A0]/g, ' ')` for exactly this reason. Never write the
expectation by copying a rendered string out of a terminal — the two characters
are indistinguishable there.

**Why:** the same `formatInTimezone(iso, zone, 'full')` call renders
`8:15\u202fPM UTC` for the `UTC` zone and `4:15 PM EDT` for `America/Detroit`.
U+202F (narrow no-break space) and U+0020 look identical on screen and in a diff,
so a `toContain` written against one form fails against the other with a message
showing two apparently identical strings — *"expected '…' to contain '…'"* where
the received text visibly contains the expected text. The zone is data, so which
form you get is decided by the caller's coordinates: a test that passes in
Michigan fails at a UTC fallback, and a byte-identity sweep can differ by a
character nobody can see.

The same class covers U+00A0 (no-break space), which some locales use between a
number and its unit.

**Verify:** `node -e "const {DateTime}=require('luxon'); for (const z of ['UTC','America/Detroit']) console.log(z, [...DateTime.fromISO('2026-09-03T20:15:00Z',{zone:z}).toLocaleString(DateTime.DATETIME_FULL)].map(c=>c.codePointAt(0).toString(16)).join(' '))"` — the UTC row carries `202f` where the Detroit row carries `20`. More generally, pipe any suspect rendered string through `cat -A` or `[...s].map(c=>c.codePointAt(0).toString(16))` before writing an expectation against it.

**Evidence:** 2026-09-03 (`35c69bc`, critical-alert-banner T1). Two
`formatCriticalAlertBanner` tests failed against a banner whose text was visibly
correct; the axis was the zone, not the format. Both were UTC-fallback cases and
both passed for `America/Detroit`. Resolved by normalising inside `formatExpiry`
rather than by encoding U+202F in the expectations, because whitespace that
varies by the caller's coordinates is a latent trap for every later assertion,
grep and byte-identity sweep over the same output.

**The style decides the shape too, not only the separator, 2026-11-27**
(plan-dateline-timezone-overrides triage, codex-R2/R3). `formatInTimezone`'s styles do not share
a date or a zone-label shape: `full` (the banner's `formatExpiry`) renders
`November 26, 2026 at 6:00 PM GMT-11`, while the default `medium` (`get_alerts` Effective and
Expires) renders `Nov 26, 2026, 6:00 PM` with **no** zone label. A plan that asserts `Nov 26`
against the banner, or a label against `get_alerts`, is red on correct code. Read the call
site's style before writing either expectation.

**Status:** active. Related: [G10] (byte-identity sweeps — an invisible
character is the purest form of a diff you cannot read), [G11] (read the
rendered output; this is the case where reading it is not enough and you have to
read its code points). Lintable in the narrow form: a grep for `\u202F` in
`tests/` expectations, or a check that no rendered-time assertion contains a bare
`' PM'`/`' AM'` without normalisation upstream.

---

## G76 — `api.weather.gov/alerts` serves ~7 days regardless of the `start`/`end` window, so a zero over a long span is retention, not absence

**Trigger:** querying the NWS **archive** endpoint (`/alerts?event=…&start=…&end=…`,
as opposed to `/alerts/active`) to establish that something does or does not
happen — a calibration histogram, a coverage claim, "this event type never
carries severity X".

**Rule:** measure the **span actually returned**, not the span requested, and
say so beside any zero. `props.map(p => p.sent).sort()` gives the real window in
two lines. A zero row is only evidence of absence if a known-frequent control
event returns rows spanning the whole query.

**Why:** the endpoint accepts a 365-day window without complaint, returns HTTP
200 and a well-formed `FeatureCollection`, and quietly serves only the recent
slice it retains. Nothing in the response says the window was truncated. So
"0 Hurricane Warnings over 12 months" and "Hurricane Warnings do not exist" are
the same bytes, and the wrong reading is the natural one — you asked for a year
and got an answer.

This is [G47]'s failure with a different mechanism: there the upstream is
rate-limited and the well-formed body parses to a legitimate-looking zero; here
the upstream is perfectly healthy and the *window* is the lie. G47's control
(is a known-common type present?) does **not** catch it, because the retained
slice contains plenty of common types. The control has to be a **span**
measurement, not a presence check.

**Verify:** query a known-frequent event over 365 days and compute the span of
the returned `sent` timestamps:
`https://api.weather.gov/alerts?event=Tornado%20Warning&start=<now-365d>&end=<now>&limit=500`
— 2026-09-03 this returned 159 rows spanning **7.0 days** (2026-08-27 to
2026-09-03).

**Evidence:** 2026-09-03 (critical-alert-banner T7). The calibration needed to
confirm that Tornado, Tsunami, Extreme Wind and Hurricane Warnings fire. Tornado
Warning came back 136/159 firing; the other three came back `0 rows` over 12- and
24-month windows and would have been recorded as "confirmed absent from the feed"
or, worse, as evidence about the gate. The span control showed the archive holds
one week, so those three are **unverified rather than confirmed** — recorded that
way in the design plan's Verification section instead of being glossed.

**Status:** active. Related: [G47] (the same "zero that looks like data", where
the cause is rate limiting and the control is a presence check — this entry is
the one that control misses), [G10] (prove the measurement is not vacuous),
[G28] (a probe that fails and reports a clean negative). Lintable: a helper that
refuses to report a zero without printing the returned span would close it.

---

## G77 — NWS re-issues a cancelled warning under the same event name, so an event-type filter sees a tornado warning that is over

**Trigger:** classifying NWS alerts by `event` name, or writing any gate,
histogram or coverage claim over `api.weather.gov` alert properties.

**Rule:** the CAP quadruple, not the event name, says whether an alert is live.
A cancellation arrives as the **same `event` string** with
`severity: Minor`, `urgency: Past`, `certainty: Observed`, `response: AllClear`.
Any gate meant to fire on live hazards must test `urgency` (or `messageType`),
and **widening or removing the urgency term un-suppresses every cancellation** —
that is a regression even though it reads like a loosening.

**Why:** "Tornado Warning" is not a state, it is a product name, and NWS uses it
for the cancellation as well as the warning. A filter written as
`event === 'Tornado Warning'` therefore selects a set in which some members are
over. On a safety surface the consequence is the mirror image of this project's
usual failure: not a fabricated all-clear, but a **fabricated alarm** — a banner
announcing a life-threatening tornado warning that was cancelled twenty minutes
ago, which costs the reader's trust in every future banner just as surely.

**Verify:** pull a week of Tornado Warnings from the archive and tally the CAP
axes: 2026-09-03 gave `Extreme/Immediate/Observed/Shelter` ×136 and
`Minor/Past/Observed/AllClear` ×23 across 159 rows. Then confirm the project's
gate rejects the second group — `isCriticalAlert` fires on exactly 136.

**Evidence:** 2026-09-03 (critical-alert-banner T7 calibration). The design
plan's gate excluded these **by accident**: the `urgency ∈ {Immediate}` term was
written to catch imminence, and cancellation-filtering fell out of it unnoticed.
It was found only by asking why 23 of 159 Tornado Warnings did not fire, rather
than by celebrating that 136 did. Recorded because the next person tuning
`DisplayThresholds.criticalAlert` will read `urgencies: ['Immediate']` as a
strictness knob and will not know that relaxing it re-admits cancelled warnings.

**Status:** active. Related: [G4] (never trust the HTTP 200 alone — here the
payload is valid and the *event name* is the misleading part), [G13] (a fixture
that cannot discriminate — a Tornado Warning fixture set with no cancellation in
it cannot see this), [G53] (a claim inheriting edges the heuristic was allowed to
get wrong). Lintable: a test asserting `isCriticalAlert` is false for a
`Minor/Past/Observed/AllClear` record under a firing event name — worth adding.

**Extension (2026-12-05, nws-alert-message-type) — `AllClear` is not the cancellation's
signature, and `urgency` guards only the gate legs that test it.**

- *The quadruple above is the common case, not the rule.* A live tally of
  `/alerts?message_type=cancel&limit=200` on 2026-12-05 gave `Minor/Past/Observed/AllClear` ×171,
  `Moderate/Past/Observed/Monitor` ×17, `Severe/Past/Observed/Monitor` ×11,
  `Minor/Past/Observed/Monitor` ×1; at `limit=500` that evening, 41 Severe/Monitor. `urgency: Past`
  held for all of them; `response` and `severity` did not. Many of the Severe/Monitor ones are VTEC
  `/O.UPG/` ("The … Watch has been replaced"): the watch is cancelled because a warning or advisory
  replaced it, so the hazard continues and the record keeps its future Onset/Ends and instructions.
  To say "this record is a cancellation", test `messageType === 'Cancel'` exactly
  (`nwsMessageTypeLabel`, `src/utils/nwsMessageType.ts`); never infer it from `response` or
  `severity`. `get_alerts` with `active_only: false` showed such a cancellation as the **first** block
  under 🟠 until c3d65356.
- *A gate with several alternative legs needs the exclusion before every leg.* `isCriticalAlert`
  returns `bySeverity || byResponse` (`criticalAlert.ts:143-156`); only the severity leg tests
  urgency. The `response: Evacuate` leg would fire on a `Cancel / Past / Evacuate` record that reached
  the active feed, and the banner's active total counts raw features, so a `Cancel / Past / Monitor`
  record inflates it when another record fires. Not observed: the active feed held 0 `Cancel`
  records on 2026-12-05. Deferred to ROADMAP row 229 (banner messageType exclusion; plan review
  codex-R2). **Verify:** pass one `Cancel / Past / Evacuate` record and one genuine critical alert
  through the banner reader; only the genuine one should drive the banner and its count — today the
  cancellation does.

Evidence: commits ee168362, c3d65356, dcd93e59 (2026-12-05); fixture
`tests/fixtures/nws-alerts-message-type.json`.

**Extension (2026-12-24, nws-test-messages) — only `status` says that a message is real.**
`/alerts/active` includes tests: 1,007 `Test Message` records in 7 days near Montgomery County,
Maryland, and a test Tsunami Warning for the West Coast on 2026-12-17 with the axes of a real one.
A test placed before a real warning took the banner's place. Mark and sort tests, never drop them
(`src/utils/nwsTestStatus.ts`). `/alerts` is cut at 500 records, newest first, and has a `next` link
on every page, so a link is no proof that more follows.

---

## G78 — A feature whose failure renders nothing still has an error-handling docs surface, and `## Docs impact` will not name it

**Trigger:** shipping anything with a **silent** failure posture — a garnish
section that degrades to nothing, a positive-assertion-only element that omits
itself — or writing a design plan's `## Docs impact` for one.

**Rule:** walk `docs/ERROR_HANDLING.md` for every feature that can fail, not
only for the ones that print something when they do. "It renders nothing" is
itself the thing a reader needs told, and it is a decision worth defending in
prose, not an absence of content.

**Why:** `## Docs impact` is written by asking *what will the user see that is
new*, and the honest answer for a silent failure is "nothing" — so the bullet
never gets written and the page never gets touched. But a reader who asks "what
happens if the alerts lookup fails during a forecast?" gets no answer anywhere,
and the plausible guesses are all wrong: that it errors, that it retries, that
the absence means quiet. The silence is load-bearing and undocumented silence
reads as an oversight rather than a design.

**Verify:** for each new failure path, find the sentence in
`docs/ERROR_HANDLING.md` that a user hitting it would land on. If the answer is
"there is none because nothing renders", that is the finding, not the
justification.

**Evidence:** 2026-09-04, v1.28.0 release, step 4b. The critical-alert banner's
plan set documented the silent-omit posture thoroughly — `docs/TOOLS.md` has a
whole section on why absence is not an all-clear, and `CLAUDE.md` carries it as
a convention — but `docs/ERROR_HANDLING.md`, the page that exists to say what a
user sees when something breaks, said nothing. That page already documents the
lightning feed's in-result ⚪ at length, which is the same class of question with
the opposite answer, so the gap was visible only by walking the page rather than
the changelog. Caught by the release-stage backstop, which is the last reader
who could still fix it cheaply.

**Status:** active. Related: [G73] (the docs task runs before the diff-review
fixes, so shipped prose can describe pre-fix behaviour — same page, different
cause), [G31] (the architecture map's completeness loop, which catches a missing
*module* but not a missing *page*). Lintable: no — nothing mechanical can tell
a deliberate silence from an undocumented one.

---

## G79 — A lock whose expected value is read from a gitignored path passes locally off an untracked artifact and dies on a fresh clone

**Trigger:** a new test whose expected value is a *generated* artifact — a
fingerprint, a golden payload, a captured baseline — that an earlier step of the
same run wrote somewhere convenient, typically `.claude/scratch/`.

**Rule:** **inline the generated literal into the test file.** A test may read a
fixture only from a path the repo actually carries (`tests/fixtures/`). Before
trusting a green run on any test with an external expected value, move the file
aside and re-run: if the suite errors rather than fails, the expected value was
never in the repo.

**Why:** the artifact is real, correct, and provably derived from the right
side — every property the lock needs — and it is still absent everywhere except
the machine that made it. `.claude/` is gitignored wholesale
(`.gitignore:26`, slashless), so the file is invisible to `git status`, survives
every local run, and is simply not there on a clone or in CI. The failure is not
a wrong assertion but an `ENOENT` at import, which takes the **whole suite
file** down before a single assertion runs — so the contract the file was added
to enforce is not weakened, it is entirely absent, and the local green run says
nothing about either.

This is [G10]'s vacuity trap arriving from a new direction. G10 warns about a
baseline taken from the *wrong side*; here the baseline is taken from exactly
the right side (a `git worktree` at `main`, which is the hard part and was done
correctly) and then made unreachable. Provenance and availability are separate
properties and getting the first right does nothing for the second.

**Verify:** `git check-ignore -v <every path a test reads>` — any hit is the
bug. Then `mv` the file aside and re-run the suite; it must still be green.

**Evidence:** 2026-09-08 (`b4e4823`, tools-list-slimming T5). The shape
fingerprint was correctly generated from a `main` worktree and hashed identical
to the branch — then sourced with
`readFileSync(new URL('../../.claude/scratch/fingerprint-from-main.json', …))`.
41/41 green locally, including the CI-shaped `HOME=$(mktemp -d)
DOTENV_CONFIG_PATH=/nonexistent` run, which pins the *environment* and says
nothing about the *filesystem*. With the file moved aside:
`Error: ENOENT … open '.../.claude/scratch/fingerprint-from-main.json'`,
`Test Files 1 failed`. Fixed by inlining the literal.

**Status:** active. Related: [G10] (baseline provenance — the other half of the
same question), [G26] (retired 2026-11-27; the repo's own gitignored `.env` once made a local run
unrepresentative), [G41] (a check that cannot fail). Lintable: **yes** — a grep
for string literals under `tests/` containing `.claude/` or `../..` outside
`tests/fixtures/` would catch this mechanically.

**Extension (2026-12-24, nws-test-messages).** Design captures stay in the primary checkout: a build
clone does not have them. Copy what a test needs into `tests/fixtures/`.

---

## G80 — The alerts coverage sentence names authorities and mechanisms in one list, and a trim or an insertion silently re-attaches the wrong mechanism

**Trigger:** editing `get_alerts`'s coverage sentence — in
`src/server/weatherServer.ts`'s `TOOL_DEFINITIONS`, in `docs/TOOLS.md` §`get_alerts`, or in a
`CHANGELOG.md` bullet — whether to add a country or to shorten the list.

**Rule:** each authority must sit with **its own** mechanism, and the mechanism
clause must not be able to slide onto a neighbour. Keep the CAP-feed countries
in one bracketed group (`— via their official national CAP feeds — India …, the
Philippines … and Indonesia …`) and every non-CAP authority outside it. After
any edit, read the sentence back and name, for each country, which feed type it
just claimed.

**Why:** the sentence is a mixed list — some entries are authorities (NOAA,
ECCC, MeteoAlarm, JMA), some are authority-plus-mechanism (the three national
CAP feeds) — and English conjunction lets a trailing conjunct inherit the
preceding prepositional phrase for free. Deleting the sub-national matching
narrative leaves `…Indonesia (BMKG) via their official national CAP feeds, and
Japan (JMA)`, which asserts JMA publishes CAP. It does not: JMA publishes the
H27 disaster-prevention XML schema, which is precisely why `src/services/jma.ts`
exists separately from `src/services/nationalCap.ts` and why `src/types/jma.ts`
says "JMA H27 schema, not CAP". The result is a **false coverage claim on the
safety surface**, produced by an edit that removed text rather than adding any,
and no test can see it — nothing in `tests/` asserts on description text at all.

**Verify:** `grep -n "CAP" src/server/weatherServer.ts docs/TOOLS.md` and check that every
country inside a CAP clause is one of IN, PH, ID, and that no other authority
trails one.

**Evidence:** 2026-09-08 (`62521ba` and `f78f6da`, tools-list-slimming T4/T6).
It happened **twice on one branch, from two different causes**. T3's trim
produced it in the tool description; the coherence read caught it. T6's G46
re-read then found `docs/TOOLS.md:368` carrying an independent instance that
predated the branch — `…38 European MeteoAlarm member countries …, via their
official national CAP feeds, India …, and Japan …` — where the misplaced clause
attaches CAP to *Europe* as well. Two authorities mis-described on one page, on
the alerts surface, shipped and unnoticed.

**Status:** active. Related: [G53] (a routing heuristic promoted to a rendered
claim inherits every edge it was allowed to get wrong), [G46] (a docs task
writes the plan's promise, not the code's behaviour — which is how the
`docs/TOOLS.md` instance was found), [G11] (only reading the rendered text
catches it). Lintable: partially — the Verify grep is mechanical.

---

## G81 — `String.length` is a count of UTF-16 code units, so a budget named in bytes under-reports and always in the unsafe direction

**Trigger:** any assertion, constant or published figure that states a **size in
bytes** and gets that size from `JSON.stringify(x).length`, `str.length`, or a
`.length` on anything that is not already a `Buffer`/`Uint8Array`.

**Rule:** measure with **`Buffer.byteLength(s, 'utf8')`**. Then add a positive
control asserting the payload actually contains non-ASCII, so the two rulers
provably differ and a later "simplification" back to `.length` cannot pass every
test in the file.

**Why:** `.length` counts UTF-16 code units. Every character outside ASCII costs
more bytes than code units — an em-dash (U+2014) is one code unit and **three**
UTF-8 bytes, a degree sign two — so a code-unit count is always **less than or
equal to** the byte count. That direction is the whole problem: a budget checked
with the short ruler reads green while the real payload is over the ceiling. It
cannot fail loudly, only quietly, and the gap widens with every non-ASCII
character an editor adds. The error is small enough to look like rounding
(8 bytes on `basic`, 24 on `full` — about 0.06%) and is therefore invisible to
exactly the review that would catch a large one.

The trap is not the arithmetic, which everyone knows. It is that a name can
carry the claim: a constant called `TOOLS_LIST_BYTE_BUDGET` compared against a
`.length` reads as correct at every call site, and the three published figures
downstream of it inherit the wrong unit without anyone restating it.

**Verify:** `grep -rn "\.length" --include="*.ts" src tests | grep -i byte` —
any hit where a byte-named thing is measured by `.length` is the bug. Then, in
the test itself, assert `Buffer.byteLength(payload, 'utf8') > payload.length`;
if that fails the payload is pure ASCII and the two metrics are indistinguishable,
which is worth knowing too.

**Evidence:** 2026-09-08 (tools-list-slimming, codex-DR-2). `TOOLS_LIST_BYTE_BUDGET`
and `tests/unit/tools-list-budget.test.ts` measured `JSON.stringify(...).length`;
`README.md`, `CHANGELOG.md` and the `src/config/tools.ts` comment all published
those numbers as bytes. Remeasured: `basic` 12,979 → **12,987**, `full` 30,812 →
**30,836**, and the `main` baselines 17,442 → 17,458 and 40,212 → 40,254. Both
presets pass on either ruler, so nothing shipped wrong — the defect was the unit
on a number four places claim.

**Status:** active. Related: [G4] (never trust the 200/the green alone), [G47]
(a control that proves the measurement happened at all), [G62] (assert the
construct, not a vocabulary word), [G82] (a fingerprint documenting fields it
never derives — the same release's other instance of a name outrunning what the
code does). Lintable: **yes** — the Verify grep is mechanical.

---

## G82 — A fingerprint's comment can claim fields the derivation never projects, and the lock still passes

**Trigger:** a golden/fingerprint test whose header comment enumerates what it
covers, where the projection function and the comment were written at different
times — or where the expected literal was generated by a *separate* script that
projected a different field set.

**Rule:** the comment lists **exactly** what the derivation function projects,
and names what is deliberately outside it. When you add a claim to the comment,
add the field to the projection in the same commit, and prove the new field red
by flipping one value of each type it can hold ([G41]).

**Why:** a fingerprint is a lock the *next* editor reads rather than re-derives.
Its comment is the interface; the projection is the implementation; and nothing
compares them. A comment claiming coverage the code does not have is worse than
no comment, because it converts an absent check into a believed one — the editor
who changes a default reads "no parameter, enum, default or `required` entry
changed" and concludes the lock has their back.

The failure is invisible from the green run in both directions: the lock passes
because the values it *does* project are unchanged, and it would also pass if
every unprojected field were rewritten.

**Verify:** read the projection function and the comment side by side, then
mutate one value of every field the comment names. Any mutation that does not
turn the suite red is a field the comment claims and the code does not check.

**Evidence:** 2026-09-08 (tools-list-slimming, codex-DR-1). The Contract 3 header
and the expected literal's own comment both said the fingerprint proved "no
parameter, enum, default, or `required` entry" changed, while `deriveFingerprint`
projected `params`/`required`/`enums` only — all 31 defaults across 12 tools were
outside it. Nothing wrong shipped (a line-diff of every `default:` key between
`main` and the branch was empty), but flipping
`get_forecast.include_severe_weather`, `get_current_conditions.source` and
`search_location.limit` all passed. With `defaults` derived, those same three
flips fail exactly their three tools.

**Status:** active. Related: [G41] (a check that cannot fail), [G10] (baseline
provenance), [G79] (the same lock's other trap), [G81] (the same release's other
name-outruns-code instance). Lintable: no — it needs a human to compare prose
against a projection.

## G83 — Centralizing a per-tool pointer makes it configurable away, and lets its wording outrun the capability it points at

**Trigger:** consolidating guidance repeated across many tool descriptions onto
one tool ("call X when Y happens"), or widening the wording of a pointer that
already exists.

**Rule:** before moving a pointer onto one tool, answer both halves. **Reach** —
can the tool it now lives on be switched off? If a preset or a hand-composed
`ENABLED_TOOLS` can omit it, the pointer disappears for that install, and the
model never learns the tool exists. **Span** — does the destination tool's
*capability* cover everything the new wording claims? A sentence that widens from
"this tool errored" to "any tool errored" has just promised coverage the handler
may not have. Bound the claim in its own first clause, name the scope in
`docs/TOOLS.md`, and file the widening as its own item rather than smuggling it
into the consolidation.

**Why:** the per-tool form is redundant but self-carrying — each tool's pointer
ships with that tool, so it is present exactly when it is relevant. Centralizing
trades bytes in every client's context for a single point of failure that is also
a *configuration* surface. And the trade is invisible in the default install,
which is the one anybody tests: every preset here keeps the status tool, so only
a hand-composed list loses the pointer, and nothing fails loudly when it does.

**Verify:** enumerate the configurations that omit the destination tool and check
the pointer's reachability in each (the presets *and* a hand-composed list, both
sides of the change). Then read the destination handler and count the upstreams
it actually probes against the number the new sentence implies.

**Evidence:** 2026-09-08 (tools-list-slimming, v1.28.1). Four weather tools each
carried "use `check_service_status` on error"; the clause moved onto
`check_service_status` itself, which now reads `Call this after any weather tool
returns an error`. Measured both ways. **Reach:** `ENABLED_TOOLS=get_forecast`
and `get_forecast,get_alerts` reach the pointer on `main` and not on the branch;
all four presets keep it. Accepted, because on `main` that pointer named a tool
the model could not call. **Span:** the sentence now spans 17 tools while
`src/handlers/statusHandler.ts` probes NOAA and Open-Meteo only, so a RainViewer,
JMA, NIFC, FIRMS, NWPS or Blitzortung failure is not diagnosable there
(`codex-DR-3`, deferred to a design item). Worst case is one wasted call
returning a truthful two-service report, never a false all-clear — which held
only because the description bounds itself in its first clause, `Check whether
the upstream weather APIs (NOAA, Open-Meteo) are reachable`. `docs/TOOLS.md` §7
was still describing the pre-move wording at release and was corrected there
(`226eb27`).

2026-12-24 (alerts-tool-off-wording): the pointer need not stand in a tool
description. Seven notes inside answers, and the server `instructions`, said to
call `get_alerts` in an install without it; the life-threatening alert banner was
one. A pointer can also travel on an error text, which no search of the render
code finds. `src/utils/alertsToolPointer.ts` now holds both forms of each
sentence, and `tests/unit/alerts-tool-off-wording.test.ts` counts the places in
`src/` that name the tool.

**Status:** active. Related: [G81], [G82] (the same release's other two), [G12]
(one edit, every site). Lintable: partly — reach is mechanically checkable by
dumping `tools/list` per preset; span is not.

---

## G84 — A hand `curl` of `api.weather.gov` without the service's own `Accept` header reads a staler document than production does

**Trigger:** checking a rendered NWS value by hand — confirming a timestamp,
a field's presence, or a payload's key set with `curl`, `jq`, or a browser,
to verify what the server rendered.

**Rule:** send the header the service sends. `NOAAService` requests forecast
and gridpoint documents with `Accept: application/geo+json`
(`src/services/noaa.ts:65-66`); a bare `curl` sends `*/*` and can be served a
**materially older cached copy from the same URL**. Before calling a rendered
value wrong, re-issue the probe with the service's header — and if the two
disagree, the header is the first suspect, not the renderer.

**Why:** the failure looks exactly like a rendering bug, and it points the wrong
way with confidence. There is no error, no cache header worth reading in the
output, and both responses are well-formed, correctly-shaped, plausible JSON —
so the natural conclusion is that the handler formatted the wrong field or the
wrong timezone. The gap is not a few seconds of drift either; it is large enough
to survive every sanity check a person would apply to a timestamp.

**Verify:**

```bash
curl -s "https://api.weather.gov/gridpoints/LWX/97,71/forecast" | jq -r .properties.updateTime
curl -s -H "Accept: application/geo+json" \
  "https://api.weather.gov/gridpoints/LWX/97,71/forecast" | jq -r .properties.updateTime
```

Two different values from the same URL in the same minute means this entry is
live. Confirm against the service itself by constructing `NOAAService` and
calling `getForecast` directly — that is the value production renders.

**Evidence:** 2026-09-08 (`f5d51a3`, forecast-auto-source-contract T1). The
built dist rendered `**Updated:** Sep 8, 2026, 1:33 PM` for Washington DC. A
bare `curl` of the daily gridpoint endpoint reported
`updateTime: 2026-09-08T16:52:27+00:00` — 12:52 PM local, **41 minutes
earlier** — and the render was nearly filed as a defect on that basis. Five
repeats of the bare form all returned `16:52:27Z`; five with
`Accept: application/geo+json` all returned `17:33:11+00:00`, matching the
render exactly, as did `NOAAService.getForecast` invoked directly. Adding
`?units=us` (which the service also sends) made no difference; the `Accept`
header was the whole of it.

**Status:** active. Related: [G10] (a probe that is not testing what you think
it is — this is the hand-probe twin of the base-worktree configuration trap),
[G11] (read the real output — and make sure the thing you compare it against is
real too), [G48] (a fixture supplying a value the live resolver never produces;
here it is the *verification* that reads a value production never saw). Not
lintable — it is a property of a CDN, not of the code.

---

## G85 — A handler that forwards `...args` to a sibling handler passes keys the forwarding tool never declared

**Trigger:** adding a parameter to a tool whose handler is also reached through
a composite tool (`get_weather_summary` fans out to the forecast, current-
conditions and alerts handlers), or reading a composite's pass-through spread.

**Rule:** a composite handler that builds its sub-call arguments with a raw
spread forwards **every** key the caller sent, including ones absent from the
composite's own `inputSchema`. `src/server/weatherServer.ts` does no per-tool schema
validation, so an undeclared key is not rejected at the boundary — it arrives
at the sub-handler and behaves exactly as if the sub-tool had been called with
it. When you add a parameter to a fanned-out handler, decide explicitly whether
the composite should expose it, null it out, or inherit it silently, and write
the answer down. Do not assume the composite's schema is the gate; it is not.

**Why:** the composite's schema reads as a contract and is not one, so the
reachable surface is larger than the declared surface and nothing says so. The
gap is invisible from either end — the sub-handler sees a normal argument, and
the composite's schema looks complete — which means the behaviour is discovered
by a user, not by a test or a reviewer reading one file.

**Verify:** `npx vitest run tests/unit/weather-summary-allowlist.test.ts`. It
derives the expected forwarded keys from `get_weather_summary`'s declared
`inputSchema.properties`, sends every declared key **and** every known
sub-handler key in one call, and asserts each section receives exactly the
allowlisted set. `grep -n '\.\.\.(typeof args' src/handlers/weatherSummaryHandler.ts`
must return nothing: the spread is gone. For any *new* composite, the same
question applies from scratch: read how it builds its sub-call arguments.

**Evidence:** 2026-09-08, `codex-MAJOR-1` on the forecast-auto-source-contract
diff review, downgraded to minor and deferred at triage. `weatherSummaryHandler.ts`
nulls only `location_name`, `city_name`, `compare_models` and `ensemble_spread`,
so `granularity` — never declared on `get_weather_summary` — reaches the
forecast handler and produces an hourly forecast inside a summary. The spread
dates to `1e960b9` (2026-07-13), so this pre-dates the branch that found it by
two months; v1.29.0's new hourly source note simply made the path visible, where
it is correct about the product it labels. Removing the capability is a scope
decision, not a bug fix, which is why the entry is here rather than a patch.

**Status:** **resolved for `get_weather_summary`, 2026-09-24** (`6a68911`,
tool-schema-truth T1; lock `7eed9c8`, T4). The summary now builds `subArgs` from
an allowlist, and the invariant is stated above it: *a composite forwards only
what it declares*. It declares and validates `source` and stops forwarding
`granularity` and every other sub-tool key. The lock derives its expectation
from the schema rather than restating it, so declaring a key without forwarding
it, or forwarding one without declaring it, both go red (mutations M3 and M6).
The entry stays in place for the next composite tool. Related: [G19] (the
sub-handler contract a composite inherits without restating).

---

## G87 — A parser that anchors on `\n` reads a repository that has no EOL policy, and a Windows clone is the input nobody tests

**Trigger:** writing or reviewing a regex that reads *source text* — a `.ts`, a
`.json`, a script — rather than an API response, in a repo with no
`.gitattributes`.

**Rule:** anchor block boundaries as `\r?\n`, never a bare `\n`. There is no
`.gitattributes` in this repo, so an ordinary Windows clone under
`core.autocrlf=true` checks every text file out with CRLF endings, and any
parser anchored on `\n` alone throws on that checkout. Character classes are the
quiet exception that hides the bug: `\s` and `[\s\S]` already absorb a `\r`, so a
parser can be *mostly* CRLF-safe and fail on the one literal `\n` in it.

**Why:** the blast radius is larger than "a bash script a Windows contributor
cannot run anyway". `scripts/lib/derived-facts.mjs` is read back by
`tests/unit/derived-facts.test.ts` through `toolNames()`, which opens the real
`src/config/tools.ts` — so a CRLF checkout turns a portability nit into a red
`npm test`. It is also a *regression* introduced by centralization: the
`grep -cE` derivation this module replaced counted lines and was line-ending
agnostic by construction. Moving a derivation from a line-counting tool to a
block-matching regex silently adds an EOL dependency the old code never had.

**Verify:**

```bash
node -e "import('./scripts/lib/derived-facts.mjs').then(async m => {
  const src = (await import('node:fs')).readFileSync('src/config/tools.ts','utf8');
  console.log(m.parseToolNames(src).length,
              m.parseToolNames(src.replace(/\n/g,'\r\n')).length);
})"
```

Two equal numbers is the fixed state; a throw on the second is the trap.

**Evidence:** 2026-09-09, `codex-m1` on the issue-88-tool-count-source diff
review, dispositioned **fix now**. `BLOCK_RE` at `scripts/lib/derived-facts.mjs:36`
read `\[\n`; under CRLF `parseToolNames` threw `TOOL_NAMES block not found`
while the LF path returned 17. `ENTRY_RE` on the next lines needed no change —
its `\s*` was already tolerant, which is exactly why one literal `\n` was easy to
miss in review.

**Status:** active, fixed at the one site. Related: [G79] (the same module's
lock reading a path that does not exist on a fresh clone), [G82] (a derivation
whose comment outruns what it projects). Lintable in principle — a grep for
`\\n` in a `*.mjs` regex would find it — but there is one such parser today.

## G88 — A linked worktree shares `.git/config`, so a `git config` run inside one changes every checkout of the repository

**Trigger:** setting any `git config` value from inside a `git worktree` — most
often `core.autocrlf`, `core.eol` or a hook path — while probing a portability
or checkout-shaped question.

**Rule:** a linked worktree isolates the **working tree**, not the
configuration. `git config <k> <v>` inside one writes the shared `.git/config`
of the main repository, so it applies to the main checkout and to every other
worktree from that moment on. Scope the experiment to the worktree with
`git -c <k>=<v> <command>`, or set it and unset it in the same breath and then
read `.git/config` back to confirm. Never leave a checkout-affecting setting
behind at the end of a probe.

**Why:** the damage is delayed and the symptom names the wrong problem. The
setting does nothing until something is re-checked-out, so the worktree that set
it behaves correctly and looks clean. The *next* worktree created inherits it,
checks out the shell scripts with `#!/bin/bash\r` shebangs, and every one of
them fails as:

```
env: './scripts/update-docs-for-release.sh': No such file or directory
```

Exit 127, `No such file or directory`, on a file that plainly exists and is
executable — the kernel is reporting the missing interpreter `/bin/bash\r`, not
the missing script. Nothing in that message points at `core.autocrlf`, and
nothing points back at the worktree three steps earlier that set it.

**Verify:**

```bash
git worktree add /tmp/probe HEAD && cd /tmp/probe
git config core.autocrlf true
grep -n autocrlf "$(git rev-parse --git-common-dir)/config"   # the SHARED config
```

A hit is the trap. `git config --unset core.autocrlf` and re-read before doing
anything else.

**Evidence:** 2026-09-09, the `/test-drive` for issue-88-tool-count-source
(Observation 2). Setting `core.autocrlf true` inside the CRLF probe worktree
landed six lines into the real repository's `.git/config`; the writer dry-run
worktree created next inherited it and died at exit 127 with the message above.
The main working tree was undamaged only because its files were never
re-checked-out — `file(1)` confirmed LF throughout and `git status` stayed empty.
A `core.autocrlf` probe is exactly the shape of the next test drive that touches
[G87]'s parser, so this will recur.

**Status:** active, method-level — there is no code fix, only the scoping
discipline above. Related: [G87] (the parser that makes a CRLF probe necessary
in the first place), [G42] (a release tool that mutates before it aborts, which
is why these probes belong in a throwaway worktree at all).

---

## G89 — A full-suite gate is a reader of every test file, not just the task's declared files

**Trigger:** two tasks marked `parallel-safe` on disjoint `Files:` lists, where
one of them **temporarily** edits and restores a live test file — a G41 control,
a mutation probe, a "prove the pin is load-bearing" step — while the other runs
the full suite, or runs a script that runs the full suite
(`scripts/update-docs-for-release.sh:166` runs `npm test`; the checker only
collects since `ae94183`).

**Rule:** decide `parallel-safe` on the **read set at acceptance**, not on the
declared write sets. A suite discovers tests tree-wide, so every task whose
acceptance runs it is a reader of every test file in the tree. Serialize the
pair, or run one in an isolated worktree. Disjoint `Files:` lists are not
sufficient and never were.

**Why:** three distinct failures, none of which looks like a scheduling problem
when it lands. The reader can load the deliberately mutated test and execute with
its filesystem pins removed — writing state outside its own touch set. It can
catch a non-atomic `cp` restore halfway and see a half-written file. And a
sibling's own F12 lock (`git diff --quiet HEAD -- <the anchored test files>`) goes
**red on work that is correct**, because the mutation is in flight. All three are
nondeterministic and all three get attributed to the diff.

This is the case [G50] does not reach. G50 fires when a temporary write lands on
a file in *neither* task's list; here the mutated files are in the mutating
task's **own** declared list, which is exactly what makes the pair look safe.

**The read set is the whole tree, not just `tests/`.** The entry was written
about a sibling mutating a test file, but a full suite compiles and exercises
`src/` too, so a sibling mid-edit **anywhere** is enough. 2026-09-11
(met.no fallback): T4 and T5 were a declared `parallel-safe` fork on genuinely
disjoint file lists, and T4's acceptance — a full green gate — ran while T5 had
three handler files half-written. T4 reported two failing critical-alert files
as "unrelated to my work", which was the correct call and cost a round trip to
establish; they were T5's, and they were real. A subagent that stops and reports
rather than fixing a sibling's file is behaving well; the marker is what is
wrong. **`parallel-safe` requires disjoint *acceptance*, not just disjoint
files**, and a full-gate acceptance is disjoint from nothing.

**Verify:** for each `parallel-safe` pair, list what each task's acceptance
*reads*, not what it writes. If either acceptance step is `npm test`, the full
gate, or a script that runs them, the read set is the whole tree and the pair is
only safe if neither task writes anything the suite loads — including
temporarily.

**Evidence:** 2026-09-09 (issue-95-server-factory). Filed as `codex-R2` by the
plan review and confirmed against the tree by triage: T2's G41 control blanked
the two `ANALYTICS_SALT` pins in `tests/unit/tool-name-parity.test.ts` and
`tests/unit/tools-list-budget.test.ts` — the exact files T3's full-suite
acceptance reads, directly and again through the doc checker. The plan was
amended to serialize T3 after T2 before the run started. The same reasoning then
fired a **second** time during execution, on a pair the amended plan still
permitted in parallel: T5's acceptance runs the doc checker over `src/` comment
files T4 was editing, so `/run-plan` serialized T4 and T5 as well. Twice in one
plan, on pairs a `Files:`-list check called disjoint.

**Status:** active. Related: [G50] (the narrower case, a write outside both
lists), [G14] (why a checker run is a suite run), [G27] (restore by `cp`, which
is what makes the window non-atomic), [G90] (the other edge a task graph forgets).

---

## G90 — A task after a parallel fork needs an explicit join edge

**Trigger:** two or more tasks may run in parallel, and a later task — final QA,
a byte-identity sweep, a release-notes or version step, anything that records the
finished state — declares a dependency on only one of them.

**Rule:** make the downstream task depend explicitly on **every** branch whose
output belongs in the state it describes. Grouping the siblings under one phase
heading is prose; the dependency edge is what the orchestrator schedules from.

**Why:** the downstream task captures the wrong artifact, and the wrong artifact
is the **durable** one. A QA record or a byte-identity sweep names a SHA, requires
a clean tree, and is what `/release` reads afterwards — so a task that starts
after one sibling and before the other can record a pre-sibling build, read the
other sibling's in-flight edits as a dirty tree, or describe a branch that is not
yet final. Nothing goes red; the artifact is simply wrong, and it is trusted later
precisely because it was written by the verification step.

**Verify:** for every task in a graph, ask which tasks must have **committed**
before its first command runs, and check that each is named in its `depends on`.
A task whose job is to describe the finished branch depends on every task that
changes the branch.

**Evidence:** 2026-09-09 (issue-95-server-factory). Filed as `codex-R1` by the
plan review. T4 and T5 were an explicit parallel fork; T6 — the byte-identity
sweep that records both SHAs, requires a clean tree and writes the QA record
`/release` reads — declared `depends on T5` alone. Amended to `depends on T4 and
T5` before the run, and named in the task graph as the Phase 2 join. It was the
less likely of the two review findings to fire (T4 is `haiku`-sized, T5 is not),
and it was the one whose failure would have been permanent.

**Status:** active, method-level — this is a plan-authoring check, not a code
fix, so it belongs in `/impl-plan`'s graph construction and `/plan-review`'s
parallel-safe pass. Related: [G89] (the other edge a task graph forgets), [G50].

---

## G91 — Filtering `commit-identity.sh` through `grep` turns its refusal into silence, and the commit proceeds

**Trigger:** running `.claude/scripts/commit-identity.sh` and piping it through
`grep`/`awk` to keep the output short — `| grep -E "^class"` — anywhere a command
is about to commit. Most acutely when the commit targets a **different**
repository (`--repo <internal-repo>`), which is the case the flag exists for.

**Rule:** the guard's **exit status** is the signal, not a line in its output.
Capture it: run the script, keep its output, and branch on `$?` — or at minimum
`grep ... || { echo "IDENTITY CHECK DID NOT RUN"; }`. And run it with the cwd
**inside the dev-workflow project**, passing `--repo` to name the other
repository; these scripts anchor on the project, not on their own location or on
your cwd, so `cd`-ing into the target repo first makes the script refuse.

**Why:** a refusal and a clean pass are indistinguishable through a filter — both
print no `class` line, and no-output reads as nothing-to-report. The script's
whole job is to stop a command before it writes, and a `grep` that matches
nothing is a check that cannot fail ([G41]). The failure is silent in the worst
place: an identity guard that did not run looks exactly like one that passed, and
the commit lands either way, because the `&&` is usually on the `git add` rather
than on the guard.

**Verify:** run the check with a deliberately wrong anchor — from inside a
directory with no `.claude/dev-workflow.conf` above it — through your usual
filter. If you see nothing and would have proceeded, the filter is the defect.
The script prints a multi-line `ERROR: not inside a dev-workflow project.` to
which `^class` cannot match.

**Evidence:** 2026-09-09 (issue-95-server-factory, `/run-plan` archive step). The
six in-repo commits were each guarded correctly (`class ok`). The seventh — the
`Archive plan set` commit in `weather-mcp-internal` — was run after `cd`-ing into
that repo, so the script exited with `ERROR: not inside a dev-workflow project.`,
the `| grep -E "^class"` printed nothing, and the commit was made unguarded. It
happened to carry the right identity (verified afterwards with `git log -1
--format=%an/%ae/%cn/%ce`, and the check re-run correctly from the project root
returned `class ok`), so nothing was wrong — but nothing had checked, on the one
commit of the run that went to a different repository with its own config.

**Status:** active. Lintable in the weak sense that a command body can be grepped
for `commit-identity.sh` piped into anything; the real fix is for the calling
command to test the exit status. Related: [G41] (a check that cannot fail), [G47]
(a control that proves the measurement happened at all), [G28] (a probe that fails
reporting as a clean negative), [G88] (the other worktree/repo-boundary trap).

---

## G92 — A diff-of-diffs between two trees is never empty, because `git diff` stamps each file's blob hashes into the header

**Trigger:** proving two runs of the same command behaved identically by
comparing `git diff` output from two worktrees — a branch checkout and a base
checkout — over the files the command writes.

**Rule:** compare the **hunks**, not the stream. Pipe both sides through
`grep -v '^index '` before `diff`, and pass `--unified=0` as well. Better still,
compare the **fact under test** rather than bytes: serialize the values the
change actually owns (a capture manifest) and diff those, so a multi-purpose
command that legitimately rewrites other things cannot make a correct run look
wrong.

**Why:** `git diff` emits `index <pre-image>..<post-image>` for every file, and
those are content hashes of that file in each tree. If the two trees differ in
the file **at all** — even on a line the command under test never touches — all
four hashes differ and the diff-of-diffs is non-empty while both runs behaved
identically. No context setting suppresses the header: `--unified=0` fixes the
*adjacent-line* half of this trap, where a branch-only line near a changed line
bleeds into the context and makes the two streams differ. They are two halves of
one mistake — comparing the bytes of a diff instead of the behaviour it
describes — and fixing only the half you have met leaves a check that still
cannot pass.

**The tell is that the acceptance criterion is unsatisfiable on correct work.**
If the comparison is meant to prove "the two writers agree" and the two trees
were *made* to differ by the very change under test, then whole-stream equality
was never achievable. Re-measure the invariant rather than editing the tree to
satisfy it ([G41]).

**Verify:** in any two worktrees of this repo that differ in a tracked file,
run the same command in both, then
`diff <(git -C A diff --unified=0 -- F) <(git -C B diff --unified=0 -- F)` and
`diff <(git -C A diff --unified=0 -- F | grep -v '^index ') <(git -C B diff --unified=0 -- F | grep -v '^index ')`
— the first is non-empty, the second is empty.

**Evidence:** 2026-09-11 (issue-88 site half, T6 E5). Two worktrees — the branch
at `8127a1c` and `main` at `8d604bd` — each ran
`./scripts/update-docs-for-release.sh patch`, and the plan required the
zero-context diff-of-diffs over `CLAUDE.md`, `docs/README.md`, `package.json`,
`package-lock.json` and `server.json` to be **empty**. It differed in exactly two
lines, both `index` headers, for `CLAUDE.md` and `docs/README.md` — the two files
whose test count T3 had raised on the branch. Excluding the header lines the two
streams were byte-identical, which is the claim that was actually under test.
The corroboration that this is header noise and not behaviour: `package.json`,
`package-lock.json` and `server.json` carried **identical** `index` lines on both
sides, correct because that plan never touched them. The `--unified=0` half of
the same trap had already been caught at review time (`codex-R2`) and fixed;
the header half survived into the run because the fix addressed the instance
rather than the mechanism.

**Status:** active. Related: [G41] (the check itself was the thing that was
wrong), [G10] (the other "prove two runs agree" trap — an identical hash is not
evidence until you show the construct was rendered on both sides), [G42] (the
release writer is the multi-purpose command that makes whole-file comparison
hopeless here).

---

---

## G93 — A trailing-optional parameter makes *position* a moving target, for every selective-forwarding caller and every positional assertion

**Trigger:** appending an optional parameter to a function that already ends in
a run of optional ones — the house pattern here for threading a new service
into a handler without touching its existing call sites.

**Rule:** appending is safe for the **signature** and unsafe for two things
around it.

- **A caller that forwards a *shortened* argument list does not reach the new
  slot by appending.** Count the parameters that caller omits and pass an
  explicit `undefined` for each one before the new argument. Reordering the
  signature to put the new parameter somewhere more natural is the tempting
  wrong remedy: it breaks every call site the trailing position exists to
  protect.
- **An assertion that finds a value by its position breaks while the behaviour
  it protects is unchanged.** Pin the contract — *is this flag among the
  arguments*, *is this slot empty* — not the index or the argument count.

**Why:** the whole point of a trailing optional is that 38 call sites compile
unedited, and that success is what hides the two exceptions. The caller case
fails *loudly* when the types differ (a `MetnoService` will not assign to an
`AcisService`) and **silently** when they do not — a service handed to the wrong
parameter, which is the same shape as [G19]'s warning one level down. The
assertion case is worse because it fails **red on correct work**: the next
person sees a critical-alert test failing on a diff that never touched the
banner, and the cheapest way to make it green is to change the number, which
re-arms the same tripwire for the parameter after this one.

**Verify:** for each caller of the changed function, count its actual arguments
against the parameter list and check the new value lands in the slot you meant.
Then `grep -rn "toHaveLength(\|mock.calls\[0\]\[" tests/` over the tests that
exercise those callers, and `grep -rn 'last[A-Z][a-zA-Z]*Of(' tests/` for
source-scraping helpers keyed on position.

**Evidence:** 2026-09-11 (`cf102f5`, met.no fallback T5). `metnoService` became
`handleGetForecast`'s 9th parameter and all 38 external call sites compiled
unedited, exactly as the plan predicted. Two things it did not predict.
`handleGetWeatherSummary` calls that function with **six** positional arguments,
dropping `acisService` and `criticalAlertBanner`, so appending bound the service
to the `acisService` slot — filed pre-run as `gemini-R1` and fixed with an
explicit `undefined, undefined, metnoService`. And two pre-existing
critical-alert tests went red on behaviour that was **provably unchanged**:
`critical-alert-dispatch.test.ts` asserted the banner flag was the *last*
dispatch argument, and `critical-alert-summary.test.ts` that the summary passed
*exactly six*. Neither was among the nine lock files the plan named, and the
plan's own enumeration grep could not have found them — it requires
`handleGetForecast(` with a paren, and the dispatch test builds that string at
runtime from a bare name. Both were re-pinned to the contract and three
mutations confirm they still catch a dropped flag, a threaded flag, and the
summary dropping the service.

**Status:** active. Related: [G19] (the summary substitutes its own argument
list rather than forwarding an absent parameter — this is the positional
mechanic underneath that rule), [G62] (the other "a lock breaks on a change it
was not protecting against" shape), [G45] (a mutation only goes red where the
contract can reach it — the reason re-pinning to the contract is the fix and
bumping the number is not).

---

## G94 — A fallback that turns an error into an answer leaves the error-handling page overstating what fails, and adds an upstream no changelog bullet ever names

**Trigger:** adding a fallback behind an existing upstream — a second service
that answers when the first one cannot — or writing the `## Docs impact` for
one.

**Rule:** a fallback changes two pages that its own changelog bullet will not
send you to. Walk `docs/ERROR_HANDLING.md` and narrow every error the fallback
now prevents, naming the cases where the message still applies. Then walk the
tables in `docs/DATA_SOURCES.md` and the attribution footer of `README.md`, because the
fallback's upstream is a new public data source even though nothing in the
feature list changed.

**Why:** the bullet for a fallback is written about *resilience* — "X no longer
fails when Y is down" — so the docs walk goes to the tool reference and stops.
But the error catalogue is an inventory of what a user sees when something
breaks, and the fallback has just made one of its entries wrong; and the
source table is an inventory of who the data comes from, which a resilience
bullet gives no reason to open. Both pages are inventories, and a change framed
as behaviour never points at an inventory.

**Verify:** for the upstream now behind a fallback, read every error block on
`docs/ERROR_HANDLING.md` and ask whether a user would still see it. Then
`grep -n '<new upstream>' README.md docs/DATA_SOURCES.md` and confirm a hit in a
sources table and in the README's attribution footer. (The table was in the README
until 2026-12-26.)

**Evidence:** 2026-09-11, v1.30.0 release, step 4b. The met.no fallback's docs
task (`817d7f3`) covered `docs/TOOLS.md` thoroughly — a routing table, the
absent `"metno"` source value, the horizon, the attribution, the both-down
case — and added MET Norway to the README's intro sentence. Three sites it did
not reach. `docs/ERROR_HANDLING.md` still presented an Open-Meteo 5xx and a
connection failure as terminal, which for `get_forecast` outside the US they no
longer are. The README **Data sources** table had no MET Norway row, though
every other upstream including later additions has one. And the attribution
footer named every source but MET Norway, whose CC BY 4.0 licence is the one
here that actually mandates attribution. All three found by the release-stage
docs walk, the same backstop that caught [G78].

**Status:** active. Related: [G78] (the other `docs/ERROR_HANDLING.md` gap, and
the inverse case — there a failure rendered nothing, here a failure stopped
happening), [G31] (the architecture map goes stale for the same reason: a new
module has no user-visible bullet to hang off), [G19] (the summary path a
fallback must be threaded into explicitly).

---

## G95 — A test helper's default parameter turns an "absent" fixture into a present one, silently

**Trigger:** writing a fixture for an **absent** field — `undefined`, a missing
key, "upstream did not publish this" — through a shared builder or render helper
that declares a default for that parameter (`function renderAt(distance,
containment = 20)`).

**Rule:** a helper that must be able to produce an *absent* value takes that
parameter **without a default**, explicitly at every call site. A JS default
substitutes on an `undefined` **argument**, not merely on a missing one, so
`renderAt(1.1, undefined)` and `renderAt(1.1)` are the same call — and the
fixture you wrote to mean "NIFC published nothing" silently becomes the default.
Widen the parameter's type (`unknown`) rather than reaching for a sentinel.

**Why:** this is [G13]'s degeneracy one layer up — not a fixture that repeats a
*value*, but a **helper that manufactures one**. It is strictly harder to see:
the call site reads `containment: undefined`, which is exactly what the contract
is about, and the assertion that should have gone red goes green against a
containment of `20`. The test then reads as coverage of the absent case while
never once exercising it. The house convention here makes it recur by
construction — `wildfire-band-rounding.test.ts:12-15` says in its own doc comment
that it **copied** its helpers from `wildfire-handler.test.ts` rather than
importing them, so each new wildfire test file inherits the default along with
the helper, and the next parameter that needs an absent case meets it again.

**Verify:** for every test helper with a defaulted parameter, grep its call
sites for that argument passed as an explicit `undefined`, `null`, or a variable
that can hold one. Any hit is either a fixture that is not testing what it says,
or a default that should not exist. Then drop the default and confirm the
absent-case assertion still passes — if it now fails, it was never testing the
absent case.

**Evidence:** 2026-09-17 (`e115d84`, wildfire-display-coherence T3). The copied
`renderNifcAt(distanceKm, containment = 20)` turned the `not reported` fixture
for an absent containment into a containment of `20`, which renders
`**Containment:** 20% ██░░░░░░░░` — so the contract asserting `not reported`
would have failed against *correct* code, and a builder chasing the failure
could plausibly have "fixed" the implementation instead. Caught by the subagent
while writing the file; the default was dropped and `containment` made explicit
at all five call sites. Related: [G13] (the degenerate-fixture parent), [G56]
(two live encodings where only one is a sentinel — the defect this fixture was
written to lock).

**Status:** active. Not lintable in general — a defaulted parameter is ordinary
and correct everywhere the absent case is not under test, so only a human can
tell which defaults sit in front of a contract about absence.

## G96 — A construct assertion over a whole rendered string can be satisfied by a *different* part of that string

**Trigger:** pinning a *shape* rather than a literal — a regex, a "starts with a
capital and ends in a period", a "contains exactly one heading" — and applying it
to a **whole** rendered report or a whole concatenated field, when the property
is really about one sub-structure inside it.

**Rule:** apply the construct to the **exact sub-structure the mutation would
touch**, not to the string that contains it. Parse the block out first (a regex
with the whole block's shape, and let it throw when it does not match), or strip
the known neighbouring part off the end, *then* assert. If the assertion can
still pass when a neighbour supplies the property, the neighbour is what it is
testing.

**Why:** this is the failure mode [G45] does **not** cover, and the distinction
matters because a builder who has read G45 will check the wrong thing and
conclude the contract is sound. G45 says a mutation only goes red where the
contract can **reach** it — the wrong *layer*. Here the contract reaches exactly
the right layer and still passes, because a rendered report is a concatenation
and a shape assertion over a concatenation is satisfied by **any** part of it
that has the shape. Both halves of a marine sea-state description end in a full
stop, so "ends in a full stop" is true of the joined string whether or not the
separator between them exists.

**Verify:** for each construct assertion, delete the thing it is about and
re-run. If it stays green, name what else in the string satisfied it — there is
always something, and that something is the real subject of the test.

**Evidence:** 2026-09-17 (`7c941d4`, marine-render-parity T5), both instances
found by the executing subagent running the plan's own mandated mutations, and
neither predicted by the plan. (a) Contract 7 asserted
`/^[A-Z][^.]*\.(\s|$)/` on `getSafetyAssessment`'s whole `description` to pin
that D3's full stop separates the rung name from the context sentence. Dropping
the `'.'` left `Moderate Conditions dominated by local wind waves.` — which
still starts with a capital and still ends in a period, because the *context
sentence* carries its own. Three of the four branches stayed green under the
exact mutation they existed to catch; only the no-context branch went red. Fixed
by slicing the known context suffix off and asserting `/^[A-Z][^.]*\.$/` on the
remaining rung-name portion. (b) Contract 3 checked the `⚪ … Unknown` header as
a `toContain` substring; deleting the `**Safety:**` line from
`formatSeaStateBlock` left the header intact, so the contract never saw a
truncated block. Fixed by parsing the whole block with one regex that throws
when the block is malformed, which then also reddened contract 1.

**Status:** active. Related: [G45] (the layer half of the same problem — read
both before concluding a mutation is uncatchable), [G13] and [G32] (a fixture
that cannot discriminate), [G62] (a lock that stops meaning what it says when
the vocabulary gains a second render site), [G82] (a comment claiming fields the
derivation never projects — the same "the assertion is not about what it says it
is about" family). Not lintable: only a human can say which sub-structure a
construct assertion is really about.

---
## G97 — `npm run examples` reports "All captures succeeded" while writing an upstream *error* into a shipped example

**Trigger:** running `npm run examples` — the bindings' conditional gate
addition whenever a tool's output shape changes — and committing what it
produces.

**Rule:** regenerate **only** the example whose output shape actually changed,
and **read the capture before committing it**. The script takes a filter
argument (`scripts/capture-examples.mjs:435-436`), so
`npm run examples boating` rewrites one file. Then grep the regenerated files
for a captured failure before staging:

```bash
git diff --stat examples/ && git diff examples/ | grep -nE '^\+.*(❌|Error retrieving|Unable to fetch|Rate limit exceeded|\(unavailable\)|Could not retrieve)'
```

The last two alternatives are `get_weather_summary`'s partial-failure wording
(`## <section> (unavailable)`, `⚠️ Could not retrieve <section> data`,
`src/handlers/weatherSummaryHandler.ts:297-302`): a summary capture whose one
section failed carries neither `❌` nor `Error retrieving` (added 2026-11-28,
noaa-forecast-timezone-line plan review codex-R2). Any hit is a stop. A capture that lost hundreds of lines is the same signal by
another route — check `git diff --stat` for a large one-sided deletion.

**Why:** the script's success message is about **transport**, not content. A
tool that catches its own upstream failure and renders a polite error message
has returned text, so the capture "succeeded" and the summary line says so. The
result is that the repository's user-facing documentation ships an error message
as though it were the tool's normal output — and it ships under a commit whose
subject is about something else entirely, because a full regeneration also
rewrites every *other* example with ordinary live-data drift, and the real
damage hides in the noise. This is [G11] at the tooling layer ("the exit code is
not the acceptance") and [G47]'s shape at the content layer (a rate-limited
upstream answers with a well-formed body that reads like a legitimate result).

**Verify:** `npm run examples` on a clean tree, then
`git diff examples/ | grep -nE '^\+.*(❌|Rate limit exceeded)'`. On any run where
an upstream is throttling, this finds the captured error the summary line did
not mention.

**Evidence:** 2026-09-17 (`f91d802`, marine-render-parity T6). A full
`npm run examples` — run because `get_marine_conditions`'s output shape had
changed — rewrote **eight** files. `examples/river-and-flood.md` came back with
`❌ **Error retrieving river gauge data** … Error details: Rate limit exceeded
for NOAA`, deleting **848 lines** of gauge content including the entire
"Found 20 river gauges" listing, while the script printed `All captures
succeeded`. The river path was untouched by that branch. Seven unrelated files
and a radar PNG were reverted and only the marine capture kept. Nothing in the
gate would have caught it: `check-doc-versions.sh` does not read `examples/`,
and no test asserts on captured output.

**Status:** active. Lintable, and the better fix is in the script rather than in
every caller — `capture-examples.mjs` should treat a captured `❌` as a failed
capture and refuse to write it, which would retire this entry. Flagged as such
here. **Partly addressed 2026-10-27** (upstream-failure-iserror, `ef2d84b`, `d71d056`):
the NIFC, FIRMS and NWPS `❌` blocks now carry `isError: true`, so `capture-examples.mjs:471`
refuses them (`tool error — keeping previous content`); T5 step 5 showed the branch keep
`wildfires`, `athens-hotspots` and `memphis-gauges` while the base wrote three error blocks over them
(964 deleted lines). The entry stays **active** for any handler that still renders a `❌` with the
flag unset — the content check below is still the only guard there. Related: [G11] (read the output, the exit code is not the acceptance),
[G47] (a throttled upstream's well-formed zero needs a positive control),
[G58] (the narrative around a regenerated capture, which is the *other* half of
the examples trap and fired on the same commit), [G86] (the version stamp a
regeneration moves).

---

## G98 — The MCP registry publish is the one distribution channel no gate watches, and it silently fell six releases behind

**Trigger:** cutting a release and treating the green `publish.yml` run plus a
`latest` on npm as "published".

**Rule:** the tag push publishes to **npm only**. The MCP registry is a
**separate, manual, interactive** step — `./mcp-publisher login github &&
./mcp-publisher publish` — and its credential expires silently. Before calling a
release done, read the registry back and compare it to `package.json`:

```bash
curl -s "https://registry.modelcontextprotocol.io/v0/servers?search=io.github.dgahagan/weather-mcp" \
  | python3 -c "import sys,json;d=json.load(sys.stdin);print(sorted((s.get('server',s).get('version','') for s in d.get('servers',[])))[-1])"
```

A version older than `package.json`'s is a stop, not a cosmetic lag.

**Why:** every other outward-facing step in this project announces its own
failure. A red gate stops the release, a bad version pair fails `publish.yml`,
and a failed npm publish leaves the workflow red. The registry step has none of
that: it is run by hand after the workflow is already green, `./mcp-publisher
publish` exits **0** while printing a `401 Invalid or expired Registry JWT
token`, and nothing downstream reads the registry back. So the one channel whose
failure is invisible is also the one channel nobody is watching, and the failure
mode is not a crash but a version that simply stops advancing.

**Evidence:** found while closing out **v1.31.0** (2026-09-17). npm was at
`1.31.0` and `latest`; the registry's newest entry was **`1.25.18`, published
2026-09-02** — so v1.25.19 through v1.31.0 had never reached it, across six
releases and fifteen days, with every one of those releases reported as
published. `~/.mcpregistry_*` did not exist, and `./mcp-publisher publish`
returned `status 401: token is expired` **with exit code 0**, which is why no
release script or shell `&&` chain ever noticed.

**Status:** active. The check above is not wired into
`scripts/check-doc-versions.sh` — doing so would make a network call part of a
doc check that runs on every task — so for now it belongs in `/release` step 7's
registry verification, which the bindings already name and which this trap shows
was being satisfied by reading npm alone. Related: [G4] (never trust the status
alone — here the status is a zero exit over a 401 body), [G28] (a probe that
fails reports as a clean negative), [G39] (the npm half of the same publish, and
the reason a green workflow is not evidence about the registry), [G91]
(a guard's refusal turned into silence, the same shape one layer down).

---

## G99 — A country-code fast path can admit a coordinate the geographic predicate exists to reject

**Trigger:** a jurisdiction pre-filter that consults a **country-code set when a
code is present** and a **geographic predicate only when it is absent** —
`code ? SET.has(code) : inBoxes(lat, lon)`. The shape is attractive because a
resolved location already knows its country, so the common case costs no
geography at all.

**Rule:** the code branch is a **latency shortcut, not a second jurisdiction
oracle.** Before letting a code decide alone, ask whether that country contains
area the predicate deliberately excludes. Where it does, the code must carry the
box with it (`SET.has(code) && inBoxes(...)`), and the set splits in two —
`CODE_ALONE` for codes with no such split, `CODE_PLUS_BOX` for the rest. **Two
sets, never one with a special case**: a single set whose membership means
different things for different members is how the next reader gets it wrong.

Then check the **asymmetry**, which is where the plausible tidy-up lives. A code
belongs in `CODE_PLUS_BOX` only if the box actually covers it. Moving a code
there whose territory lives in the *other* predicate makes the conjunction
evaluate `false` forever and silently drops the feature for that whole country.

**Why:** every check passes. The suite is green, because the natural test for a
country set puts every code on **one** coordinate — and if that coordinate is
outside every box, the set is proved and the conjunction is invisible; if it is
inside, the box is proved and the set is invisible. Either way, deleting the
conjunction reddens nothing. Meanwhile the excluded coordinate has its own
zero-call test **without a code**, which returns early and looks like proof that
the point is excluded. It is not: it says nothing about the same point after
geocoding. The docs written from the plan then publish a suppression claim that
the code arm has already made false.

**Verify:** cross every deliberately excluded coordinate with every country code
a **live** provider can emit there, and write that cell ([G59]). Then mutate the
conjunction away and confirm the suite reddens. Prove each code with a **pair** —
in-box one call, out-of-box zero calls — rather than one case: a single green
case cannot tell you whether the set or the box admitted the point, and moving
the whole matrix onto in-box fixtures destroys the isolation that made the set
testable at all.

**Evidence:** 2026-09-18 (`9cffd30`, nws-alert-jurisdiction T2). Filed as
`codex-R1` by `/plan-review` against the plan, before any code existed, and
absorbed as impl rev 1. The critical-alert banner's new pre-filter put `gu`, `mp`,
`vi` and `as` in one set with `us` and `pr` and let any of them decide alone.
`MP` names the **whole** Northern Marianas while NWS accepts only the southern
arc, and the Open-Meteo geocoder — the last provider in both `GeocodingService`
orders, and the only one that emits ISO territory codes at all — returns `MP` for
Pagan as readily as for Saipan. So a `city_name` falling through to it would have
paid an uncached HTTP 400 and two `securityEvent` warns at precisely the points
the new box was drawn to exclude, while the planned suite stayed green and
`docs/TOOLS.md` said no lookup was made there. The fix is the two-set split above;
the mutation row that pins it (M7 — revert the conjunction) turns **9** cases red,
and **none** of them existed in the plan's first draft. The asymmetry half is
real too: `pr` cannot move into the box set, because Puerto Rico lives in `isInUS`
and not in `isInNwsTerritory`, so the relocation has the same red set as deleting
`pr` outright.

**Status:** active. Partly lintable — a `Set` of country codes read in the same
expression as a coordinate predicate is greppable, though whether a given code
spans served and unserved area is not. Related: [G59] (the cross-product rule
this is a directional instance of — the empty cell here is *code admits, box
refuses*), [G48] (which provider can emit the value at all — the reason `MP` is
reachable and `pr` is reachable only on one path), [G54] (mutate each term of the
compound separately; that is what exposes an unpinned conjunction), [G53] (the
predicate this one guards, and why it is not simply widened), [G46] (the docs
sentence that published the claim the code had already falsified).

---

## G100 — A synchronous store method does not make its *caller's* read-modify-write synchronous

**Trigger:** any handler that reads an entity from a synchronous store, `await`s
anything at all, and then writes that entity back — the classic shape being
"read the existing record, geocode/fetch something, merge, save".

**Rule:** the merge base must be re-read **after the last `await` on the path**
and immediately before the write, with no `await` between the two. A value read
before an `await` is a snapshot, and how stale it can be is bounded by the
awaited work, not by the store. Where an earlier read is still needed to pick a
*branch* (a partial-update mode, a validation path), keep it — but it must not
supply any field that is written back.

**Why:** `src/services/locationStore.ts` is synchronous on purpose. That is the
whole argument for having no lockfile: the read and the write are one
synchronous run, so the collision window was measured at 0.14 ms without
`fsync` and 10.4 ms with it. The design plan then stated that bound as though it
were the *system's* window. It was not.
`src/handlers/savedLocationsHandler.ts` read the existing entry at `:162`,
awaited Nominatim at `:185`, and restored omitted `notes`, `activities`,
`description` and `alternateNames` from that pre-await snapshot at `:231-244` —
so on a full re-save by `location_query` the real window was **external
geocoder latency**, three to four orders of magnitude wider than the number the
design defended. A second client's metadata edit during the round trip was
silently overwritten, and the store being synchronous did nothing about it
because the race was never inside the store.

The generalisation is the part worth keeping: **making a module synchronous
buys you atomicity only across that module's own call.** A caller can reopen
the window as wide as it likes, and nothing in the module's type, tests or
design can see it. The store's own contracts all stayed green throughout.

**Verify:** move the omitted-metadata restoration back onto the pre-await
`existingLocation` and run
`tests/unit/saved-locations-metadata.test.ts` — the two "Concurrent metadata
edit during a geocoded re-save (contract 9)" cases go red and **every
store-level contract in `tests/unit/location-store.test.ts` stays green**, which
is the shape of the trap ([G45]).

**Evidence:** 2026-09-18 (`883a978`, saved-locations-durability T2). Found by
the `/plan-review` codex leg (R1) against the *plan*, not the code — the design
had written its own revisit trigger for precisely this ("any `await` appearing
between the store's read and its write") and then did not apply it to the one
handler that already had one.

**Verify line run clean, 2026-11-23** (`68bdd5d`, `0ca76fe`,
saved-location-null-entry-bounds T5/T6). The merge base was renamed `mergeRaw` and
is now read as `unknown` through `readStoredMetadata`; it is still the one
post-`await` read. Moving it above the geocoder `await` turns exactly the two
contract-9 cases red and nothing in the new handler test file, so
`saved-locations-metadata.test.ts` remains the only lock for this rule.

**Status:** active. The caller-level sibling of [G20], which is the same
mechanism one layer down — there an `await` between a boolean guard and the
check that reads it, here an `await` between a read and the write that depends
on it. Related: [G45] (why the store's own contracts cannot catch this), [G19]
(the second public path a handler-level rule has to be checked against).

---

## G101 — `realpathSync` reports `ENOENT` for a dangling symlink and for an absent path alike, so "fall back to the literal path" destroys the link

**Trigger:** resolving a user-configurable file path before writing it —
especially before a `rename`-based atomic replace — where the path may not exist
yet.

**Rule:** do not use `realpathSync` to find a write target. Walk the chain
yourself, bounded, and distinguish the two states `realpathSync` conflates:

- `lstatSync(p)` throws `ENOENT` ⇒ **`p` is the target** (nothing there yet).
- `lstatSync(p)` says not a symlink ⇒ **`p` is the target**.
- `lstatSync(p)` says symlink ⇒ `readlinkSync(p)`; `p` becomes the link text
  when absolute, otherwise the link appended to `dirname(p)` **as it is written** (corrected 2026-12-25, below). Continue.
- A hop cap (32 here) ⇒ fail. A link cycle must not spin.

**Why:** `realpathSync` resolves the *whole* chain and throws `ENOENT` both when
the path itself is absent and when a symlink in the chain points at something
absent. A fallback reading "on `ENOENT`, use the literal path" therefore cannot
tell those apart, and in the dangling case it renames the new file **over the
symlink**, deleting the link and writing the content at the link's own pathname.
The user's dotfile manager or synced folder silently stops being wired up, and
the first save is when it happens — the state where the target does not exist
yet is exactly the *normal first run* for that setup.

`rename` is what makes this destructive rather than merely wrong: an in-place
`writeFileSync` follows a symlink, dangling or not, so this whole class of bug
**appears only once you make the write atomic**, which is the opposite of the
direction people expect a robustness fix to break things in.

**Verify:** create a symlink whose target does not exist but whose parent
directory does, save through it, and assert `lstatSync(link).isSymbolicLink()`
is still `true` and the formerly absent target now holds the content — case (g)
in `tests/unit/location-store.test.ts`. Restoring the `realpathSync` fallback
turns **that case and only that case** red; the live-target symlink case stays
green, which is why both cases exist ([G45]).

**Evidence:** 2026-09-18 (`76f73e6`, saved-locations-durability T3). Raised as a
blocker by the `/plan-review` codex leg (R2) against the plan text, with a
direct `/tmp` reproduction of the proposed code:
`{"targetWasLiteralLink":true,"linkIsSymlinkAfterRename":false,"intendedTargetExists":false}`.
The plan had explicitly claimed the fallback "covers a dangling link".

**Correction, 2026-12-25 (small-faults-1225).** Append a relative link to its folder as it is written (`dirname(current) + sep + link`), and build the temporary path from `dirname(target) + sep`. Never use `path.resolve` or `path.join` on either: both take a `..` off as text. Windows keeps `resolve`. Read each link as bytes and refuse one that does not survive UTF-8 (`readlinkSync(current, { encoding: 'buffer' })`, then compare the round trip).
**Why:** Where the config folder is itself a link (`~/.weather-mcp -> sync/config`, in it `locations.json -> ../locations.json`), the reader opens `~/sync/locations.json`, and the shortened path is `~/locations.json`. A save replaced that other file. In the same way a link to a name with the byte FF reads as the name with U+FFFD, which can be another file.
**Verify:** `tests/unit/store-write-target.test.ts` (both files, a sentinel at the shortened path). The walk is now `resolveWriteTarget` in `src/utils/regularFile.ts`, used by the store and the analytics salt.
**Evidence:** 2026-12-25, plan review `codex-R1` and diff review B1.

**Status:** active. Lint candidate — `realpathSync` appearing anywhere near a
`renameSync` is greppable. Related: [G102] (the other way the same atomic write
can publish something wrong), [G23] (two error codes that look like one
condition).

---

## G102 — An atomic `rename` does not make an unchecked `writeSync` complete; it publishes the truncation indivisibly

**Trigger:** any `writeSync`/`write` whose return value is discarded, and
especially one inside a temp-file-plus-`rename` sequence.

**Rule:** loop until the whole buffer is written, and treat no progress as a
failure. `fsync` and `rename` run **only after the loop completes**.

```ts
const buf = Buffer.from(data, 'utf8');
for (let off = 0; off < buf.length; ) {
  const n = writeSync(fd, buf, off, buf.length - off);
  if (!(n > 0)) throw <the save error>;   // zero or negative = no progress
  off += n;
}
```

**Why:** `writeSync` returns *the number of bytes written* and is not documented
to write the buffer whole (`node_modules/@types/node/fs.d.ts:2882-2909`). A
short write — a partial `write(2)` under `ENOSPC`, or one interrupted by a
signal — does not throw. It returns a smaller number that nobody reads. The
sequence then `fsync`s and `rename`s that **prefix** over the good file and
reports a successful save.

The trap is that the atomic replace makes this *worse*, not better. The whole
reason for the rename is "a reader sees the old file or the new one, never a
partial" — and an unchecked short write is how you hand the reader a partial
that is, by construction, indivisible and durable. The corruption the mechanism
exists to prevent arrives wearing the mechanism's own guarantee, and every
observable says the save succeeded.

**Verify:** spy on `writeSync` so the first call delegates with a truncated
length and returns that prefix count and later calls delegate in full; assert it
was called more than once and the final file is byte-identical to the full
payload — case (h) in `tests/unit/location-store.test.ts`. A second case returns
`0` and asserts the save fails with the target's bytes unchanged and no temp
residue. Restoring a single unchecked `writeSync` turns **exactly those two**
red.

**Evidence:** 2026-09-18 (`76f73e6`, saved-locations-durability T3). Raised as a
blocker by the `/plan-review` codex leg (R3) against the plan text, from the
installed `@types/node` declaration — no reproduction needed, because the
declaration says it outright and the plan had simply not read it.

**Status:** active. Lint candidate — a `writeSync(` whose result is not bound is
greppable. Related: [G101] (the other trap in the same atomic write), [G8] (a
bounded operation whose partial result must never be used as if it were
complete).

---

## G103 — `npm run typecheck` checks `tests/`, but a cast is still unchecked prose, and some files sit outside the program

**Trigger:** writing or reviewing anything under `tests/` — most sharply a cast
that stands in for a real type (`{ geocode: vi.fn() } as unknown as
GeocodingService`), a fixture object built to match an upstream shape, or any
use of `unknown` the repo's "no `any`" convention is meant to police.

**Rule (since 2026-11-29, `0451600`):** run `npm run typecheck` (`tsc -p
tsconfig.eslint.json`); it checks `src/` and every test directory (`unit`,
`integration`, `live`, `helpers`, `setup`) and is a gate step and a CI step. Two
gaps remain, and the old rule still governs them. **A cast is unchecked prose:**
`as unknown as <Service>` suppresses every structural check by construction, so
where a test's correctness rests on a type, prove it by **mutation**, not by the
fact that it compiled. **Files outside the program are not checked at all:**
`scripts/**/*.mjs` (no `allowJs`; `scripts/lib/derived-facts.d.mts` is hand-written
and nothing compares it with the `.mjs`), `vitest.config.ts` and `eslint.config.js`.
A new test directory must be added to `tsconfig.eslint.json`'s `include`, or it
falls outside both lint and typecheck.

On TypeScript 7 (`typescript@7.0.2`, since 2026-09) a one-file `tsc` with flags
fails with `TS5112` while `tsconfig.json` exists; pass `--ignoreConfig`:
`npx tsc --noEmit --ignoreConfig --module Node16 --moduleResolution Node16 --target ES2022 --strict --skipLibCheck --types node,vitest tests/unit/<file>.test.ts`
(exit 0 and no output on a clean file; 2026-09-27, `408a5ee`/`984df08`).

**Why (history; the first half is fixed):** before `npm run typecheck`, the two
halves of the gate each declined the job, and neither said so.
`tsconfig.json:27` is `"include": ["src/**/*"]`, so `npm run build` never reads
`tests/` at all — `tsc` emits zero errors because it was never handed the file.
Vitest then transpiles each module with esbuild, which strips types without
checking them ([G1]'s mechanism). So a test file is the one place in this
repository where `strict`, `noUnusedLocals`, `noImplicitReturns` and the
standing "no `any`" convention are **stated and not enforced**, and the CLAUDE.md
line declaring TypeScript strict across the project reads as though they are.

This is [G1] with the polarity reversed, and the pair is the whole picture: a
green `npm test` does not mean the build compiles, **and** a green
`npm run build` does not mean the tests typecheck. Neither alone is the
interesting fact; the two together mean a type error in `tests/` is invisible to
the entire gate.

The practical cost is a cast that silently stops describing its subject. The
house pattern for a handler fake is `as unknown as <Service>` — which suppresses
every structural check by construction, so a service that later grows a method
the handler calls leaves every such fake stale with no compiler signal. The fake
still satisfies the cast; the handler calls the missing method and the failure
arrives at runtime, in whichever test happens to exercise that path.

**Verify:**

```bash
f=tests/unit/<any>.test.ts; bak=$(mktemp); cp "$f" "$bak"; trap 'cp "$bak" "$f"; rm -f "$bak"' EXIT
printf '\nconst deliberate: number = %s;\nvoid deliberate;\n' "'not a number'" >> "$f"
npm run typecheck; echo "typecheck exit=$?"  # non-zero, names the file — the step is live
npm run build;     echo "build exit=$?"      # 0 — the build still never reads tests/
```

A zero typecheck exit means the step was removed or the file left the program's
`include`. Recorded 2026-11-29 (`0451600`): typecheck 1 (`TS2322` at the planted
line), build 0, typecheck 0 after restore.

**Evidence:** 2026-09-18 (`9f53c5f`, search-location-limit-bound T2). Raised as a
"Surprise" by the executing subagent, which had followed
`tools-list-budget.test.ts`'s `unknown`-cast pattern for convention's sake and
then noticed nothing required it. Verified by the orchestrator before curation: a
`TS2322` (`const deliberateTypeError: number = 'not a number'`) planted in
`tests/unit/search-location-limit.test.ts` left `npm run build` at **exit 0** and
`npx vitest run` at **8/8 passing**; restored by `cp` with a green control run
([G27]).

**A pre-existing file can already fail the one-file check, so compare against
`main` before reading red as your regression.** 2026-09-30,
geocoding-error-attribution T2 (`cd91514`): the one-file `tsc` on
`tests/unit/locationResolver.test.ts` exits 1 with two errors (`TS2352`, `TS2339`)
in lines the task never touched, and `main`'s copy reports the same two. Run the
check on `git show main:<file>` written to a scratch path next to it, and report
the delta, not the exit code.

**A spy typed as `ReturnType<typeof vi.spyOn>` erases the spied signature.**
2026-09-30, analytics-salt-gate T1 (`a2255f8`): `let infoSpy: ReturnType<typeof
vi.spyOn>` compiled, under a temp tsconfig that included the new test file, to
`TS7006` (implicit `any`) on the `mock.calls.map((c) => c[0])` callback. The gate, the
suite and the subagent's report were all green, and the prompt had pasted this
entry. Type a spy held across hooks as `MockInstance<typeof obj.method>` (vitest 5,
`import { type MockInstance } from 'vitest'`). Run the one-file check yourself on
any new test file; a subagent that was told to may report "not typechecked" in its
Surprises rather than doing it.

**Status:** active, re-scoped 2026-11-29 (test-typecheck-gate, `0451600`): the
mechanical fix proposed below landed, reusing `tsconfig.eslint.json` instead of a
new `tsconfig.test.json`. It exposed 166 errors in 39 test files on `d9ca5d8`, all
fixed without an assertion change. What stays active is the cast and the
out-of-program files. The history follows. **Still intact after ESLint landed (2026-10-03, eslint-toolchain):**
`npm run lint` now reads `tests/`, but untyped — it parses, it does not typecheck — and
`no-explicit-any` is deliberately off there because of this entry. **Since 2026-10-15
(eslint-typed-rules, `92cf6d8`)** `npm run lint` type-*reads* `tests/` through
`tsconfig.eslint.json` for `no-floating-promises` and `no-misused-promises`, and still does not
typecheck them: an expression whose type degrades to `any` — a type error, or the house `as any`
fake — is invisible to both rules, so a zero in `tests/` is weaker than a zero in `src/`. **Lint candidate, and the better fix is in the config rather
than in every reviewer** — a second `tsconfig.test.json` extending the base with
`"include": ["src/**/*", "tests/**/*"]` and `"noEmit": true`, run as a gate step,
would close this mechanically and cost one `tsc` pass. Until then the rule above
is the workaround. Related: [G1] (the mirror — a green suite over a broken
build), [G70] (a cast that hands the wrong seam a plausible fake), [G45] and
[G32] (mutation is the check that does work here), [G79] (the other way a test
can be green locally and not be what it claims).

**Extension (2026-12-03, gairmet-failed-hour-time T3; plan-review codex-R2):** an equality matcher does not narrow. After `expect(result.ok).toBe(true)`, a read of `result.cycleMs` on a `{ ok: true; cycleMs } | { ok: false; reason }` union is still a type error under `npm run typecheck`, because `toBe` returns `void` to the compiler. Follow the assertion with `if (!result.ok) throw new Error(result.reason);`, which narrows and also names the reason when it fails.

---

## G104 — In a Claude Code shell `grep` is a ugrep wrapper, so a plan's `grep -v '^./…'` exclusions silently match nothing

**Trigger:** running a plan's mechanical acceptance check — or writing one — that
pipes `grep -rn … .` into `grep -v -e '^./<path>'`, inside a Claude Code session
(any `/run-plan`, `/quick-fix` or subagent Bash call).

**Rule:** run acceptance greps written for GNU grep as `command grep`, for both
halves of the pipe. When writing one, prefer exclusions that do not depend on the
`./` prefix (`-e 'CHANGELOG.md:'`, `--exclude=`, `--exclude-dir=`).

**Why:** Claude Code defines `grep` as a shell function that execs its bundled
ugrep with `--ignore-files --hidden -I` and several `--exclude-dir`s. Two
behaviours differ from GNU grep. It prints `CHANGELOG.md:12`, not
`./CHANGELOG.md:12`, so every `^./` exclusion matches nothing and the filtered
hits come back through. And it honours `.gitignore`, so `node_modules/`, `dist/`
and `.devdocs` are skipped before any exclusion runs. The first behaviour
produces spurious hits ([G41]); the second can hide a real one in a gitignored
path the plan meant to search. A plan author who tested the command in a plain
terminal sees neither.

**Verify:** `type grep` prints `grep is a function` inside a session, and
`grep -rn 'x' --include='*.md' . | head -1` prints a path with no `./`.

**Evidence:** 2026-09-23 (`dfa4814`, service-status-honest-verdict T3). The
T3 acceptance grep excluded `'^./CHANGELOG.md'` and still printed the CHANGELOG
bullet that quotes the retired headline on purpose. Re-run with `command grep`,
that exclusion held, and the only remaining hit was
`tests/unit/status-handler.test.ts:165-166`. That is T2's own `not.toContain`
lock on the retired phrases, which the plan's exclusions did not anticipate. That
one is a plain [G41] spurious hit.

**Status:** active. Related: [G41] (test the acceptance check before obeying it
— this is one more way it goes spurious), [G91] (piping a script through `grep`
changes what you see). Lintable only in the plan: `/impl-plan` could write
`command grep` in every acceptance command.

---

## G105 — A filename-union inventory guard cannot see a missing provider when one file owns several upstreams

**Trigger:** a drift guard classifies source files as probed / not checked / no
network, while one file owns more than one outbound client or host — and
especially when that file sits in more than one class.

**Rule:** guard the atomic thing the user-facing claim names (the provider, client
or host), not only the source filename. Keep the expected inventory independent
of the production list it checks. A rendered list compared with the constant that
rendered it proves formatting, not completeness.

**Why:** `check_service_status`'s guard passes when every `src/services/*.ts` file
appears in `STATUS_PROBED_SOURCES`, `STATUS_NOT_CHECKED` or the test's
no-upstream list. `noaa.ts` is in the probed list, so deleting both of its
unprobed entries (NOAA river gauges and USGS) from `STATUS_NOT_CHECKED` still
leaves the filename covered. The not-checked line becomes false and every test
passes. `openmeteo.ts` and `geocoding.ts` have the same shape.

**Verify:** delete one unprobed provider whose `sources` file is also listed
elsewhere, run `tests/unit/status-handler.test.ts`, and require a red that names
the missing provider or host. Since `9fbd091` the red is `host inventory > places
every observed host exactly once`, listing every orphaned host with the file it
was seen in. Collect the misplacements and assert once on the list: an `expect`
inside the loop stops at the first orphan, so a two-provider deletion names only
one of them.

**Evidence:** 2026-09-23, service-status-honest-verdict diff review DR-M1
(codex). Deleting `NOAA river gauges (NWPS)` and `USGS` gave `Tests 17 passed
(17)`. Triage deferred the fix as a scope expansion: the shipped list is complete,
and a deletion is a deliberate edit that a diff review sees. 2026-09-26: the same
deletion now goes red naming `api.water.noaa.gov` and `waterservices.usgs.gov`.

**Status:** fixed in `9fbd091` (T2, plan-service-status-host-inventory). The USGS entry this evidence names was removed with its client on 2026-11-23 (`608fddd`); the guard required both to leave in one commit, as this entry predicts. Related: [G45] (the check cannot reach the missing
atomic fact), [G96] (an assertion satisfied by the wrong neighbour), [G32]
(mutate the plausible failure shape).

---

## G106 — A refresh that must beat a timer-enforced expiry survives until *threshold plus the enforcer's period*, not until the threshold

**Trigger:** writing a mutation or a bound for a periodic refresh that keeps
something alive against an expiry that a **different** timer enforces — an idle
prune, a TTL sweep, a heartbeat reaper.

**Rule:** the refresh period only goes wrong once it passes the threshold **plus
one period of the enforcing timer**. A mutation that nudges the refresh just past
the threshold (`threshold + 1`) stays green. So can a larger nudge that lands on
the enforcer's grid, because a refresh and a sweep at the same fake-clock
millisecond run in registration order. Pick a mutation that clears the whole
window (`threshold × 2`). Keep the production contract strict (`refresh <
threshold`): the slack belongs to the enforcer's granularity, not to the design.

**Why:** the enforcer only *observes* staleness on its own ticks. With a
15-minute prune and a 60-minute threshold, a refresh every 60 min + 1 ms re-stamps
before any prune tick sees an age over 60 minutes. The plan's mutation assumed
the threshold alone was the boundary, so it would have recorded a green mutation
as a hole in the tests.

**Verify:** in `tests/unit/lightning-prewarm.test.ts`, set `startLightningPrewarm`'s
default `intervalMs` to `SUBSCRIPTION_IDLE_THRESHOLD_MS + 1` — Block B stays
green; set it to `SUBSCRIPTION_IDLE_THRESHOLD_MS * 2` — all three Block B tests
go red.

**Evidence:** 2026-09-23 (`38ed67d`, issue-81-lightning-prewarm T4). Mutation (b)
as planned was `threshold + 1`; it and `threshold + SUBSCRIPTION_PRUNE_INTERVAL_MS`
both stayed green. The second failed on a same-millisecond tie that the refresh
won, confirmed by instrumenting the prune callback.

**Status:** active. Related: [G32] (mutate the plausible failure shape), [G41]
(prove the survival check is not vacuous), [G45] (a mutation goes red only where
the contract can reach it).

---

## G107 — Concurrent callers into the real `BlitzortungService` park in a 100 ms poll, so fake-timer tests must advance time

**Trigger:** a fake-timer unit test that starts two or more `prewarmLocation` or
`getLightningStrikes` calls against the real service before the first connect
settles — any multi-location pre-warm test.

**Rule:** after starting the calls, advance the fake clock
(`vi.advanceTimersByTimeAsync(…)`, at least a few hundred ms) before asserting.
Flushing microtasks settles only the first caller.

**Why:** the first caller sets `isConnecting` and awaits the fake client's
`connect` event. Every later caller takes `ensureConnected`'s `isConnecting` branch,
which polls with a `setInterval(…, 100)` rather than awaiting the event. Under
fake timers that poll never fires unless time moves, so the later callers stay
pending and the test asserts against a half-settled start.

**Verify:** in a Block B test in `tests/unit/lightning-prewarm.test.ts`, replace
the `settleStartup()` time advance with microtask flushes only — the second saved
location has no coverage start.

**Evidence:** 2026-09-23 (`38ed67d`, issue-81-lightning-prewarm T4). Cost the
subagent a debugging cycle; settled with a `settleStartup()` helper that advances
1,000 ms.

**Status:** active. Related: [G20] (the `isConnecting` guard that forces the
poll), [G21] (the fresh-import pattern these tests use).
**Extended 2026-11-10** (`ef973a6`, lightning-reconnect-coverage T1): a **third** parked state now
exists beside the poll. After a `close`, any query waits for the same client's next `connect`
(`waitForReconnect`). A fake-timer test that calls the real service after `close` must emit
`connect` or advance past `connectTimeout` (30 s), or its `await` never returns. Evidence: the flip
of `lightning-prewarm-service.test.ts` contract 5, which advanced only 10 s.

---

## G108 — A defect traced by reading one layer can be masked by a later one, so run the repro on the base before a plan builds on it

**Trigger:** a design or plan that states a user-visible failure ("the user sees
`No locations found`") derived by reading the code path, with a named example
input, and a live positive control on `main` that expects that failure.

**Rule:** run the example input against the built `main` **before** the plan
fixes its positive control. Trace the value through **every** layer to the
upstream, not only to the first function that forwards it. When the base does
not fail, find the layer that rewrites the value and choose an input past it.

**Why:** the reading can be right at each step it covers and still wrong at the
boundary. The fix may be correct and the tests green while the published claim
("a fractional limit returned no results") is false for the stated example. A
CHANGELOG line written from the design then ships a claim that a user can
disprove in one call.

**Verify:** the plan's live pass records the base output for the defect input,
and that output shows the failure. If it does not, the repro is wrong, not the
probe.

**Evidence:** 2026-09-24, tool-schema-truth T6. The design said
`search_location` with `limit: 2.5` reached Nominatim and Open-Meteo as a float
and returned `No locations found`. On `main` it returned 2 results.
`GeocodingService.geocode` (`src/services/geocoding.ts`) asks each provider for
`max(limit, PROVIDER_RESULT_FLOOR = 5)`, so any fraction below 5 went upstream as
the integer 5, and only `slice(0, 2.5)` used the float. The defect is real above
5: `limit: 7.5` for "Paris" rendered `No locations found` on `main`, and the
branch rendered byte-identical to `limit: 7`. The upstream 400s were confirmed
with direct requests. The CHANGELOG and a test header were narrowed in
`aec455f`; the handler fix did not change.

**Again 2026-10-19** (http-request-deadline T3): the design's measurement table said a resetting
CONNECT proxy left axios `NEVER SETTLED`, and the plan built a positive control on it. On the base,
with a proxy that calls `resetAndDestroy()` once the CONNECT line arrives, the unwrapped client
settled in about 17 ms with `ECONNRESET`, and the server retried it as a failed connection. The
control was run first, it failed, and the run halted before any row built on it. Only the silent
case was the real hang. Through the server, the reset path already matched
`docs/ERROR_HANDLING.md`, so the doc edit the plan had planned was dropped.

**Again 2026-11-25** (save-location-geocode-parity, design stage; fix `494eb7e`): review finding
M11 blamed the request shape. `save_location` sent `+`-encoded spaces and `limit=1`, while
`GeocodingService` sends `%20` and asks for at least five results. Porting those two fixes was the
review's suggested remedy. The base probe found the shape alone changed the first result on 1 of
19 raw Nominatim queries. The real divergence was one layer up: `city_name` asks Census.gov first,
and `save_location` never did. The 219 km case, `350 Fifth Avenue, New York, NY`, would have moved
from Watervliet to Greenport under the suggested port, so the defect would have stayed, in a
different wrong town. This is the same rule from the other side. When a finding names a
*mechanism*, probe that mechanism in isolation (the 2×2 of encoding × limit) **and** the shipped
path end to end, before the design adopts the finding's remedy.

**Status:** active. Related: [G10] (the base column as the defect's own proof),
[G46] (every published behavioural sentence names its proof), [G19] (read what a
layer passes on; do not infer it).

---

## G109 — `URL.hostname` keeps IPv6 literals in brackets, so a bare IPv6 comparison never matches

**Trigger:** any check on `new URL(x).hostname` (or `url.host`) that compares against,
or prefix-matches, an IPv6 address: `hostname === '::1'`, `hostname.startsWith('fd')`,
an IP-range allowlist or denylist, an SSRF guard.

**Rule:** `URL.hostname` returns IPv6 **bracketed** and **normalised**: `[::1]`, not
`::1`; `[0:0:0:0:0:0:0:1]` becomes `[::1]`; `[::ffff:127.0.0.1]` becomes
`[::ffff:7f00:1]`. A clause written against the bare or un-normalised spelling is dead
code. To refuse IP literals, key on *being* one: a leading `[` is exactly the set of IPv6
literals, in every spelling. Do not enumerate IPv6 ranges by string prefix, because
the normalised spellings slip past a prefix list.

**Why:** the analytics endpoint guard (`src/analytics/config.ts`) carried
`hostname === '::1'` from its first version. The clause could never match, so every IPv6
literal (loopback, ULA, link-local, IPv4-mapped, unspecified) passed the SSRF check. No
test exercised the guard, so a green suite was consistent with the clause never having
worked. A review then proposed prefix enumeration (`fc00::/7`, `fe80::/10`, `::ffff:`).
That would still have left `[::1]`, `[::]` and the normalised mapped form reachable. The
mutation pass measured it: under prefix enumeration, 7 of the 9 IPv6 rows went red,
because those addresses got past the guard.

**Verify:** `node -e "console.log(new URL('https://[0:0:0:0:0:0:0:1]/').hostname)"`
prints `[::1]`. Then grep `src/` for `hostname ===` and `hostname.startsWith(` and
check every IPv6-shaped operand is bracketed or is the `[` test.

**Evidence:** 2026-09-24, analytics-endpoint-hardening. The lock went in as `it.fails` in
`3c6e768`, and the fix, which rejects any bracketed hostname with the IPv4-literal message,
went in as `ee519e7`. On the built v1.32.0 artifact, `ANALYTICS_ENDPOINT=https://[::1]/v1/events` logged
`Analytics configuration loaded` `endpoint: custom`; on the branch it logs the IP-literal
error and disables analytics.

**Same trap, second spelling (2026-09-24, `3bcf9ec`, diff-review gemini N1):
`URL.hostname` also keeps a trailing dot**, and repeated ones: `https://localhost./`
gives `localhost.`, and `localhost..` gives `localhost..`. So `=== 'localhost'` and
`.endsWith('.local')` both miss a name that resolves to the same host. Strip **every**
trailing dot (`replace(/\.+$/, '')`) before comparing names. Stripping only one leaves
`localhost.` reachable, and the mutation pass showed it. IPv4 is not affected, because the
parser normalises `127.0.0.1.` to `127.0.0.1`.

**Same trap, third spelling — a socket dial (2026-10-21, proxy-socket-release, plan-review
codex-R1, `413f39c`): `URL.hostname` is URL-ready, not dial-ready.** `net.connect` /
`tls.connect` / `dns.lookup` with `host: '[::1]'` fail `ENOTFOUND`; `'::1'` resolves. Strip
exactly one enclosing bracket pair before a dial (`replace(/^\[|\]$/g, '')`, as axios does at
`lib/adapters/http.js:366`), and bracket only when rendering an authority (`CONNECT [::1]:443`).
Test the dial host and the rendered authority separately — `tests/unit/proxy-tunnel.test.ts`
(g) spies the dial, (b) checks the CONNECT line.

**Status:** active. Partly lintable: a grep for an unbracketed IPv6 literal on the right of
`hostname ===` is mechanical. Related: [G65] (the lock on the rejection messages), [G108]
(the base-artifact repro).

---

## G110 — A default-context `git diff` pulls unchanged neighbours into the hunk, so `git diff | grep -c <pattern>` counts lines nobody changed

**Trigger:** an acceptance check that proves a region is *unchanged* by counting a pattern in a
diff: `git diff main -- <file> | grep -c '<name of the thing that must not change>'` expected
to be 0.

**Rule:** diff with `--unified=0` and count changed lines only, anchored so the `---`/`+++`
headers do not match: `git diff --unified=0 main -- <file> | grep -cE '^[+-][^+-].*<pattern>'`.
Positive-control it by renaming the thing on a scratch copy; the count must become 2 (one removed
line, one added).

**Why:** git prints three context lines around every hunk. An edit that ends within three lines
of the protected block puts the block's unchanged first line into the output, and the count
reads 1 for code nobody touched. The check then fails on correct work, or a builder "fixes" the
lock to make it pass.

**Verify:** after the task, run the anchored command and its scratch-copy positive control;
0 and 2.

**Evidence:** 2026-09-25, service-status-probe-outcomes T4 (`ae6715f`), found at plan review
(codex R2). T3 rewrote the header comment of `tests/unit/status-handler.test.ts` through line 9;
the unchanged `The drift guard below…` line 11 fell inside the default context, so the plan's
original `git diff … | grep -c 'drift guard'` read 1 on a scratch copy with the guard
untouched. The anchored `--unified=0` form read 0, and 2 with the guard renamed.

**Status:** active. Mechanical — a plan-authoring lint could flag `git diff` piped into
`grep -c` without `--unified=0`. Related: [G41] (a plan's acceptance check can be spurious),
[G104] (the other way a plan's grep silently measures the wrong thing).

---

## G111 — Axios delivers an empty response body as `''`, not `null`, so a stubbed `data: null` tests a shape the real client never produces

**Trigger:** code that tests whether an axios response "has a body" (`response.data == null`,
`!== undefined`), or a unit test that fakes an empty answer by stubbing the adapter with
`data: null` or `data: undefined`.

**Rule:** treat `''` as empty too: `response.data == null || response.data === ''`. Stub the
empty case as `data: ''`, beside any `null`/`undefined` rows you keep. Better still, prove the
shape once against a real local HTTP server rather than a stub.

**Why:** with the default `responseType: 'json'`, axios 1.x returns a bodiless 200 as the
empty string. Its JSON transform skips an empty string rather than turning it into `null`. A
guard written against `null` passes every stubbed test and misses every real empty body. The
failure is quiet: the empty answer is reported as a normal one.

**Verify:** start `http.createServer` answering `200` with `content-type: application/json`
and no body, then `axios.get(url, { validateStatus: () => true })`. `data` is `''`,
`data == null` is `false`, and `!!data` is `false`.

**Evidence:** 2026-09-26, service-status-probe-outcomes, triage-T1 (`5934bad`). The Open-Meteo
probe's empty-body guard was changed from `response.data` truthiness to `response.data == null`.
Both unit rows stubbed `null`/`undefined`, and the gemini diff review filed nothing. The live
check above returned `{"data":"","isNull":false,"truthy":false}` on axios 1.20.0, so a real empty
200 would have rendered "answered normally". Found at diff triage, not by any test.

**Status:** active. Related: [G13]/[G45]/[G70] (prove a stub reaches the real code path before
trusting it). This is the same idea for the *payload*: a stub can reach the real interceptor and
still hand it a value the network never sends. **Extended 2026-09-28**
(service-status-empty-answer, `028ab8c`): the trap was latent in the NOAA probe too — it read the
status alone, so an empty 200 rendered `✅ Answered normally`. Both probes now classify through
`classifyProbeAnswer` / `isEmptyBody` in `src/utils/serviceStatusProbe.ts`, so the `''` rule is
stated once; the `''` rows for both services are pinned in `tests/unit/service-status-probes.test.ts`
(`8d9eb79`). A new probe that reads a body should call `isEmptyBody`, not restate the predicate.

**Third variant (2026-12-02, gairmet-hour-failure T1 `71e915d`; plan-review codex-R4, deferred):** axios's default `transformResponse` `JSON.parse`s a non-empty string body, so a wire body of `""` (two quote characters) also arrives as `''`. A handler cannot tell it from a bodyless 204. `parseFeed` gives both `AviationWeather API returned an empty response`, and both still **throw** (G4 holds); only the reason text could be wrong, for a body AWC has not been seen to send. Telling them apart needs a wrapped `transformResponse`, not a check in the parser.

---

## G112 — A credential-hygiene test's fixtures trip the release leak scan

**Trigger:** a plan whose tests prove that a secret never reaches a log line or
an error message — broker URLs, key-in-URL services, anything with synthetic
`password`/`token` fixtures — and any doc prose that quotes a credentialed URL.

**Rule:** expect the bindings' release leak scan (`## Release`, "Leak scan") to
hit the test file, and say so in the run's closing report so `/release` reads
the hits instead of stopping cold. Use obviously synthetic tokens
(`pw-hunter2-hyg`, `qt0ken-hyg`) so each hit is recognisable at a glance. Keep
docs off the pattern: write "a token in the query string", not `?token=…`.

**Why:** the scan matches `(api[_-]?key|token|secret|password)[^a-z]*[=:]`, and
the bindings call any hit "a stop, not a judgment call". A hygiene contract
cannot be written without a credential-shaped fixture (G13: the fixture must
carry the secret, or the absence assertion cannot fail). So the scan and the
test are in direct conflict, and the conflict surfaces only at `/release`,
after every review has passed.

**Verify:** on a branch that adds such a test, run the scan from the bindings
over `git diff main`; the fixture lines match.

**Evidence:** 2026-09-27 (`984df08`, `c897f92`, mqtt-broker-url-log-hygiene
T2/T4). Ten hits over the branch diff: two in docs (reworded before commit),
eight in the two new test files.

**Second data point, 2026-09-27** (`fa6dbd9`, stdio-eof-shutdown T2): **zero
hits** is achievable and worth aiming for. The regex needs one of its four words
followed by `=`/`:`. A userinfo URL (`mqtt://u5er-eof:pw-eof-hyg@host`) does not
match, and neither does a fixture held in a variable named `marker` rather than
`token`/`password`. The absence assertion is exactly as strong.

**Status:** active. Lint candidate: the scan could exclude `tests/` lines whose
token value matches a declared synthetic-fixture marker (e.g. a `-hyg` suffix).
Related: [G13], [G62].

---

## G113 — `memo = asyncRun()` does not publish the memo before the pre-`await` body runs

**Trigger:** a run-once or single-flight wrapper that stores the promise of an
`async` function in its own memo — `if (running) return running; running =
run();` — where `run()` can reach the wrapper again synchronously, directly or
through a callback it fires (a `close()` that fires an `onclose` handler).

**Rule:** publish the promise before the body starts:
`running = Promise.resolve().then(() => run(reason));`. Lock it with a test
whose **first** step re-enters the wrapper synchronously. A re-entry in a later
step proves nothing, because an earlier `await` has already published the memo.

**Why:** the right-hand side is evaluated before the assignment, and an `async`
function runs synchronously up to its first suspension, including evaluating
the first awaited expression. A re-entry in that window sees an empty memo and
starts a second run. This is [G20]'s window moved inside a single expression:
there is no visible `await` between check and assignment, so the G20 check
passes on a line that is still unsound. Production can be safe by accident — the
shutdown coordinator's real re-entry (`server.close()` → `server.onclose`) is
its fourth step, after three awaits — while the exported contract is broken.

**Verify:** in `src/server/shutdown.ts`, replace the deferred launch with
`running = run(reason)` and run `tests/unit/shutdown.test.ts`. Only
"a FIRST step that re-enters the trigger synchronously does not start a second
run" goes red.

**Evidence:** 2026-09-27, stdio-eof-shutdown. Found at plan review (codex R1)
against a plan that prescribed `running = run(reason)` and justified it with
G20's same-synchronous-run argument. Fixed before any code was written
(`fa6dbd9`). The mutation above (T2 M7) reddened exactly that one case.

**Status:** active. Related: [G20] (the boolean-flag form of the same window),
[G17]/[G24] (the memoised `mqtt` import, the repo's other single-flight). Not
lintable in general: whether `run()` can re-enter is a property of its callers.

---

## G114 — An unref'd deadline timer cannot enforce the deadline

**Trigger:** a coordinator that awaits cleanup steps and promises to force an
exit when a deadline fires, where the deadline's timer is `.unref()`'d — usually
because "timers must not hold the process open" was applied to every timer.

**Rule:** a deadline that is the mechanism guaranteeing termination stays
**ref'd** while the work it bounds is running, and is cleared when the work
completes. Unref only housekeeping timers whose firing nobody depends on.

**Why:** a pending promise owns no libuv handle. When the hung step holds no
socket or timer of its own, an unref'd deadline is the only thing left, so
nothing keeps the loop alive. Node drains and exits **0** without the warning and
without the forced exit, which reads as a clean shutdown. A ref'd deadline cannot
cause the hang it exists to prevent: it holds the process for at most the
deadline. A unit test with a fake scheduler cannot see any of this, because the
Vitest worker owns handles of its own. The proof has to run in a subprocess.

**Verify:** add `.unref()` back to the deadline in `src/server/shutdown.ts`.
`tests/integration/stdio-shutdown.test.ts` "a step that hangs without holding any
handle still exits 1 at the deadline" goes red (exit 0, no warning), and so does
`tests/unit/shutdown.test.ts` contract 6.

**Evidence:** 2026-09-27, stdio-eof-shutdown. The design plan (§1) prescribed
the unref'd deadline. The impl plan pinned it with a `hasRef() === false`
contract and a mutation row, and both plan review and `/run-plan` accepted it.
The codex diff review (DR-M1) reproduced the exit-0 drain in a subprocess.
Fixed in `6d04e5a`. The mutation above reddened exactly those two tests.

**Second Verify, negative** (2026-10-19, http-request-deadline T3, `0e76f7a`): the axios deadline
timer in `src/utils/httpDeadline.ts` is ref'd by this rule, but no proxy path made it the only
handle. Behind a silent CONNECT proxy, the leaked proxy socket holds the loop ([G150]). Behind a
resetting proxy, the request settles by itself. So `.unref()` there is not provable in a
subprocess, and the planned G114 row was dropped rather than weakened. Keep the timer ref'd anyway:
the rule does not depend on the proof being available. Since 2026-10-21 (proxy-socket-release, [G150] retired) the silent path no longer holds a leaked
socket, so the ref'd-timer proof is now available there; the row is left to a later curation.

**Status:** active. Related: [G37] (event-loop liveness — the other direction),
[G45] (a mutation-checked lock can pin the wrong property), [G34] (a claim about
the process has to be made in a process).

---

## G115 — A "found but unusable" error must not fall through a "try the next source" catch

**Trigger:** a fallback chain that tries one resolver, catches its failure, and
tries the next source with the same input — the shape being
`WEATHER_DEFAULT_LOCATION`: saved alias first, then geocode the same text as a
place name (`resolveDefaultLocation`, `src/utils/locationResolver.ts`). It fires
when you **add a new refusal** inside the first resolver.

**Rule:** the catch must tell "not found here" from "found here, and broken".
Only not-found may fall through. Every "found but unusable" refusal gets its own
error type, and the catch rethrows it by `instanceof` — never by matching the
message. When you add a throw inside a resolver, grep every caller for a catch
that swallows it.

**Why:** a new validation turns a record that used to resolve into a thrown
error. A broad catch reads that refusal as "not a saved alias", geocodes the
word `home`, and returns valid-looking weather for wherever the geocoder puts
it. That is a wrong-place answer, and it is worse than the error. The unreadable
file (`LocationStoreUnreadableError`) had already been through this, so the
catch named one type. The new coordinate refusal was a plain `Error`, and the
impl plan as written would have shipped the fall-through.

**Verify:** in `resolveDefaultLocation`, delete
`|| error instanceof SavedLocationCoordinateError`.
`tests/unit/saved-locations-malformed-entry.test.ts`'s default-location
bad-coordinate case goes red: it resolves through the geocoder stub instead
(mutation M10).

**Evidence:** 2026-09-28, saved-location-metadata-validation. The codex plan
review (R1) found it before the run. It was fixed in `bcc60dd` and pinned in
`22b9011`. M10 reddened exactly that one case.
2026-11-23, saved-location-null-entry-bounds (`fbc09ea`): the class now also carries
"the entry is not an object". A hand-edited `null`, `0`, `""` or `false` under the
default alias used to fail the resolver's truthiness test, read as absent and fall
through to the geocoder. The Verify line was re-run on that branch: the original
case goes red, and so do the six `is refused and never geocoded` rows in
`tests/unit/saved-location-non-object-read.test.ts`.
2026-09-30, geocoding-error-attribution: the rule was applied one layer down.
`GeocodingService.geocode` now tells a provider that answered (empty or declined)
apart from one that failed, and `resolveDefaultLocation` branches by
`instanceof GeocodingServiceUnavailableError` (`cd91514`). The Verify line above
was re-run on that branch, and the case still goes red.

**Status:** active. Related: [G100] (the same handler family; a read before an
await), [G45] (the lock must execute the fallback path, not the resolver alone).

---

## G116 — `escapeMarkdown` inside a code span prints its backslashes

**Trigger:** interpolating `escapeMarkdown(x)` between backticks — the
saved-location headings ``## `${escapeMarkdown(alias)}` ``
(`src/handlers/savedLocationsHandler.ts`, list and get) and any new code span.

**Rule:** do not escape Markdown inside a code span. CommonMark does not process
backslash escapes there, so `lake_cabin` renders as `lake\_cabin`. Inside
backticks, strip or refuse backticks and newlines instead. Keep
`escapeMarkdown` for text outside code.

**Why:** the saved-location headings have always done this. Every alias with an
`_`, `*`, `(` or `!` shows a stray backslash in `list_saved_locations` and
`get_saved_location`. The malformed-entry warning line (`bcc60dd`) avoided it by
using the raw alias with backticks and newlines stripped. The headings are left
as they were: changing them changes output for valid input, and that needs its
own decision.

**Verify:** save alias `lake_cabin` and call `list_saved_locations`. The heading
reads ``## `lake\_cabin` ``, while the warning line's
`remove_saved_location(alias="lake_cabin")` has no backslash.

**Evidence:** 2026-09-28, saved-location-metadata-validation. Seen in the dist
render of T4, and in T5's subagent, which had to mirror the escaping in its
assertions.

**Status:** active — narrowed 2026-12-04 by alert-shape-hardening (`0219b61`): a saved alias that is not plain
(backtick, quote, backslash, control or bidi character) now renders its heading outside a code span, escaped, and its
examples as a JSON literal in a `fenceRawText` fence. A **plain** alias keeps the code-span heading, so
`lake_cabin` still prints `` `lake\_cabin` ``; that remainder is deliberate (byte identity) and still a follow-up
candidate for `/prioritize`.

## G117 — A table keyed by a caller's string must be looked up by own key, and a copy of it must keep a null prototype

**Trigger:** looking up a caller- or operator-supplied string in an object — `key in table`,
`table[key]` truthiness — or copying such an object before writing it back
(`{ ...obj }`, `Object.assign({}, obj)`, `structuredClone`). Also: writing a test fixture that
contains a `__proto__` key.

**Rule:** look the key up with `Object.prototype.hasOwnProperty.call(table, key)` (the repo
idiom). When the object is written back, build it on `Object.create(null)`
(`Object.assign(Object.create(null), parsed)`), never with spread. Write a `__proto__` fixture as a
raw JSON **string**, never as an object literal.

**Why:** lowercased input reaches exactly two `Object.prototype` members, `constructor` and
`__proto__`, and both misbehave. `in` reports them present, so an empty saved-location store
answered "Successfully removed" and "Updated", and `ENABLED_TOOLS=constructor` crashed the server
at import. A copy that has `Object.prototype` turns `obj['__proto__'] = record` into a prototype
swap, and `JSON.stringify` then drops the entry while the tool reports success. The fixture trap is
the same setter: `JSON.stringify({ __proto__: { … } })` sets the literal's prototype and serialises
nothing, so the test never exercises the key it names.

**Verify:** `node -e "const s={...JSON.parse('{\"home\":{}}')}; s['__proto__']={n:1}; console.log(JSON.stringify(s))"`
prints `{"home":{}}`. `grep -rnE "\(\!?\(?[a-zA-Z_.]+ in [a-zA-Z_.]+\)" src` lists every `in` test;
read each and confirm its key is not a caller string.

**Evidence:** 2026-09-28, own-key-lookups (RF-03): `ce15d99` (store), `7feb739`
(`src/config/tools.ts`). The spread half was a plan-review finding (gemini R1): the impl plan
predicted a spread mutation would stay green, and it went red with the same set as the
parsed-path revert. A related mutation lesson: reverting the alias check in `resolveToolName`
also reddened the whole-value cases, because a non-preset whole value falls through to that
helper. A mutation in a shared helper reaches every caller of it, so predict its red set from
the callers, not from the syntax the task names.

**Status:** active. Lint candidate: the `grep` in Verify, run over `src/`.

---

## G118 — An exact-version `overrides` pin is a security fix that expires, and nothing bumps it

**Trigger:** adding, or finding, an exact version in `package.json`'s `overrides` block, especially
one that was added to clear an `npm audit` advisory. Also: a red `npm audit` at the baseline of a
run, on a transitive package.

**Rule:** treat every exact `overrides` entry as a standing item. Before any release, and at any
red baseline, compare each pinned version with the package's newest published version, and run
`npm audit --audit-level=high`. When a new advisory covers the pinned version, move the pin to the
newest version past npm's 7-day `min-release-age` (**G66**). Land that bump as its own `security:`
commit on `main`, never folded into an unrelated feature branch.

**Why:** the override holds the tree on the version it names, so the fix that was correct on the
day it landed becomes the vulnerable version when the next advisory covers it. The pipeline has no
stage that re-reads the pin. The open Dependabot PRs at the time (#105, #107–#109) did not touch
`fast-uri`. The first signal was a red `npm audit` at the baseline of an unrelated run.

**Verify:** `node -p "JSON.stringify(require('./package.json').overrides)"`, then for each entry
`npm view <pkg> version` and `npm audit --audit-level=high`. Exit 0 from audit, and a pin at the
newest version past the cooldown, is clean.

**Evidence:** 2026-09-28, saved-location-private-files baseline. `fast-uri` was pinned to 3.1.6
on 2026-09-02 (`300c7a1`) to clear the 3.1.5 advisory. Two later advisories
(GHSA-qw65-cvwx-89v3, GHSA-58mr-gqgx-xq4g) cover 3.0.0–3.1.6, so `main` @ `a39269f` failed the
gate with 2 high. The pin moved to 3.1.8 (published 2026-09-15) in `873d2b7`, merged as `59ea6c3`.

**Status:** active. Lint candidate: a check that fails when an `overrides` version is older than
the newest version past the cooldown.

---

## G119 — A dead-proxy "no external calls" probe also captures loopback, so a loopback test goes red unless `NO_PROXY` exempts it

**Trigger:** proving that a test file makes no external network call by exporting
`HTTPS_PROXY=http://127.0.0.1:9` and `HTTP_PROXY=http://127.0.0.1:9`, when the file talks to its
own `http.createServer` on `127.0.0.1`.

**Rule:** export `NO_PROXY=127.0.0.1` (and `localhost` if the file uses it) with the two proxy
variables. Then a green run proves the point: loopback bypasses the dead proxy, and any real
external request would hit it and fail fast. Without `NO_PROXY`, record the red run as
"probe misconfigured", not as evidence either way.

**Why:** axios reads the proxy variables for every request, loopback included, unless `NO_PROXY`
matches the host. The dead proxy then refuses the file's own server traffic, and the probe fails
for a reason that says nothing about external calls. The probe is correct for a file that only
stubs (G70's inert-mock check); it needs the exemption only once a real local server is involved.

**Verify:** run a loopback test file with only the two proxy variables set: its loopback rows go
red. Add `NO_PROXY=127.0.0.1`: all green.

**Evidence:** 2026-09-29, imagery-fetch-bounds T7 (`f3bf6b5`),
`tests/integration/imagery-transport-bounds.test.ts`. With only `HTTPS_PROXY`/`HTTP_PROXY` set,
15 of 18 rows failed. With `NO_PROXY=127.0.0.1` added, 18 of 18 passed in 521 ms.

**Child-env variant** (2026-10-19, http-request-deadline T3, `0e76f7a`): to drive a proxy through
the *environment*, set `HTTPS_PROXY`/`https_proxy` only in a spawned child's `env`, and delete
`NO_PROXY`, `no_proxy`, `HTTP_PROXY`, `http_proxy` and `NODE_USE_ENV_PROXY` there. The test
process's own `process.env` is never mutated. The parent dead-proxy probe then stays green,
because each child overwrites its own proxy variables
(`tests/integration/http-deadline-proxy.test.ts`).

**Direct-path variant** (2026-11-27, native-transport-connect-timeout T1/T2, `92307ad`, `45bc401`;
plan-review codex-R1): a test that asserts what the deadline seam does to a **non-proxied**
request must clear all eight names for its duration, not only the two `HTTPS_PROXY` forms.
`tunnelProxyFor` calls `proxy-from-env`, which also reads `ALL_PROXY`/`all_proxy`, so an inherited
`ALL_PROXY` silently routes the "direct" rows down the tunnel branch and they fail for the wrong
reason. Snapshot, delete and restore `HTTPS_PROXY`, `https_proxy`, `HTTP_PROXY`, `http_proxy`,
`ALL_PROXY`, `all_proxy`, `NO_PROXY`, `no_proxy` (`tests/unit/http-deadline-tunnel.test.ts`'s
`PROXY_VARS`).

**Network-namespace variant** (2026-11-13, live-test-isolation T7, `d51f1f4`): `unshare -rn` is
the stronger "no network" probe, but a fresh namespace has `lo` **down**, so every loopback test
fails with it and the probe reads as a broken gate. The first offline release-prep run went red on
61 of 5,094 tests for exactly this reason. Bring loopback up inside the namespace first:
`unshare -rn bash -c 'ip link set lo up; <command>'`, and prove the network is really gone in the
same shell (`curl -m 5 https://registry.npmjs.org` must fail). Then 5,094 of 5,094 passed.

**Status:** active, **extended 2026-11-13** (network-namespace variant). Related: [G70] (the
unit-level inert-mock probe this extends). Since live-test-isolation, `tests/integration/` runs
under `tests/setup/loopback-only.ts`, so a non-loopback connect there fails with `ENONLOOPBACK`
whatever the proxy variables say; the retired [G64]/[G71] record why that guard exists.

---

## G120 — A live probe that feeds its requests with `< request.jsonl` shuts the server down before any upstream call answers

**Trigger:** a plan's live-verification step (or a `/test-drive`, or a scratch probe) that spawns
the built dist with its JSON-RPC requests redirected from a file or a finished pipe —
`node dist/index.js < request.jsonl`, `printf … | node dist/index.js` — and any `tools/call` in
the file that reaches the network.

**Rule:** keep stdin open until every reply id has come back. Use a small Node driver that spawns
the dist, writes one request at a time and awaits each reply by id, then ends in
`process.exit(0)` ([G37]). The quick form is `(cat request.jsonl; sleep N) | node dist/index.js`,
with `N` longer than the slowest call. Then count the replies: a `tools/call` id missing from
stdout means the probe measured nothing, whatever stderr says.

**Why:** since `stdio-eof-shutdown` (`2c4cc31`, 2026-09-27) the entry point runs its shutdown on
`process.stdin` `end`/`close` (the two `process.stdin.once` listeners in `main()`, `src/index.ts`). A redirected file reaches EOF right after
the last request is read, so the server shuts down while the first upstream request is still in
flight. The process exits 0 and stderr ends with `Shutting down` / `Shutdown complete`, which reads
like a clean run. A privacy or byte-identity probe on that output passes vacuously: a sentinel
count of 0 is what a probe that never ran also prints ([G41], [G108]). Calls that fail before any
I/O, such as a validation error or a missing alias, still answer, so a probe can look half-working.

**Verify:** from a fresh `mktemp -d`, send `initialize`, `notifications/initialized` and one
`get_forecast` at a US point with `< req.jsonl`: `grep -c '"id":2' out.jsonl` gives **0**. Send the
same file as `(cat req.jsonl; sleep 20) |`: **1**.

**Evidence:** 2026-09-29, default-log-privacy T5. The plan prescribed
`timeout -s TERM 60 node <dist>/index.js < request.jsonl`. The orchestrator warned the executing
subagent, which used a stdin-holding driver; all 6 `tools/call` ids replied on every base and
branch run. The trap was confirmed afterwards on the branch dist (`6cb7464`): `< req.jsonl` gave 0
replies and exit 0; the held-open pipe gave 1.

**Status:** active. **Lint candidate:** `/impl-plan` could flag `< request` or a bare `|` into
`dist/index.js` in a plan's live step. Related: [G37] (a driver that never exits — this is the
opposite failure), [G26] (retired 2026-11-27; the same live step's cwd/`.env` trap) and [G173] (its clean-environment half), [G41] (a zero count needs a
positive control).

---

## G121 — A line-based grep for log sites misses multi-line `logger.*` calls, so a log-hygiene enumeration is incomplete by construction

**Trigger:** a plan or review that enumerates which `logger.*` calls carry a given field —
coordinates, a query, an alias, an error message — to scope a log-hygiene change (RF-07, RF-08
and their successors).

**Rule:** enumerate by parsing each call, not by grepping lines. Extract every `logger.<level>(`
call to its matching close paren, then test the whole call text for the field names, and skip
calls that already route through the accessor. A grep for `logger.*latitude` matches only
single-line calls. The house style puts each metadata key on its own line, so the key is never on
the `logger.` line.

**Why:** the design listed five raw-coordinate sites and the implementation plan's recon added
four more (`normals.ts`). Both were built from greps and hand-reading. Two more sites existed in
a file the plan already edited: the MET Norway fallback warn and the ensemble-ceiling warn in
`src/handlers/forecastHandler.ts`, each with `latitude,` and `longitude,` on their own lines. The
executing subagent found the first by reading the file. A parse-by-call sweep found the second
and confirmed nothing else. Both would have shipped under a changelog bullet saying default logs
carry no coordinate finer than 2 dp.

**Verify:**

```bash
python3 - <<'EOF'
import re, glob
for f in glob.glob('src/**/*.ts', recursive=True):
    s = open(f).read()
    for m in re.finditer(r'logger\.(info|warn|error|debug)\(', s):
        i, d = m.end(), 1
        while d and i < len(s):
            d += s[i] == '('; d -= s[i] == ')'; i += 1
        call = s[m.start():i]
        if re.search(r'\b(latitude|longitude|lat|lon|bbox)\b', call) and 'redact' not in call:
            print(f"{f}:{s[:m.start()].count(chr(10)) + 1}: {' '.join(call.split())[:160]}")
EOF
```

On `6cb7464` every hit uses an already-redacted variable (`redacted.lat`, the `sw`/`ne` pairs
from `redactCoordinatesForLogging`, `hasLat: !!…`). A bare `latitude,` hit is a site to fix. Swap
the field regex to sweep for another field.

**Evidence:** 2026-09-29, default-log-privacy T3 (`47c9a91`). A subagent Surprise flagged
`forecastHandler.ts:528`. The orchestrator's parse-by-call sweep then found `:1781`. Both were
folded into T3 with drives and per-site mutants.


**A string-aware text scanner has its own blind spot: regex literals.** The
`tests/unit/logger-error-channel.test.ts` tokenizer skips strings, templates and comments, but a regex
such as `/'/` opens a "string" that swallows every later call in the file. The allowlist rule then
passes **green** over a restored `error as Error`. The proven guard is an independent witness: a
per-file parity row (scanner count = a line match outside comments). That row went red, 3 failures,
on the same mutation (2026-10-21, `2b7024b`). Any whole-call scanner added later needs the same row.
**Status:** active. Related: [G40] (an absence claim is a grep: re-derive it per symbol), [G29]
(the doc-side version: grep the whole set, classify every hit).

---

## G123 — Sanitizing an error at its producer does not sanitize the path: a downstream catch re-logs the message, and a startup line may log the value outright

**Trigger:** removing identifying text (a hostname, a query, a URL) from the log lines of a function
whose rejection another layer catches — or claiming "no log line carries X" for a subsystem.

**Rule:** enumerate every logger call on the path, not only the producer's: every `catch` that
receives the same `Error` (it still carries the message you stopped logging), and every
construction or startup line that logs the configured value directly, at **every** level including
`debug`. Test the composed path with a unique sentinel in `Error.message` *and* in the configured
value, and scan every logger spy's arguments from construction onward. A `mockClear()` after
construction to "focus the test" is the symptom: it hides exactly the line this entry is about.

**Why:** the producer's sanitised warning does not change the rejected object. The next layer logs
`error.message` as a second warning that looks unrelated in review, and a producer-only test stays
green. Separately, an init line written before the hygiene rule existed logs the whole configured
value, so a live `LOG_LEVEL=0` check fails on startup regardless of the fix.

**Verify:** in `tests/unit/analytics-collector.test.ts`, restore `error: error.message` in
`flush`'s catch, or `endpoint: this.config.endpoint` in the constructor's `Analytics collector
initialized` debug line: contract 6 goes red either way.

**Evidence:** 2026-09-29, analytics-transport-deadline. T1 kept the hostname out of
`transport.ts`'s `req 'error'` warn. The codex plan review (R1) found `flush`'s catch re-logging the
same message; the T2 subagent then found the constructor logging `{ endpoint }` at debug. Both
fixed in `2051163`. The live row (`.devdocs/qa-analytics-transport-deadline.md`) shows 1 hostname
hit on the base and 0 on the branch at `LOG_LEVEL=0`.

**Also:** an opt-in flag that dumps a call's raw arguments is one more channel. The dispatch wrote `JSON.stringify(args)` under `LOG_PII`, so a refused `save_location` logged the saved `name`, which the README says no flag logs. The existing privacy test sent no `name`, so it stayed green (2026-12-22, named-place-not-replaced, `codex-R1`).

**Status:** active. Related: [G121] (a line-based grep misses multi-line `logger.*` calls — the
same enumeration, a different way to fall short of it).

---

## G124 — A raw `http`/`https` response closed mid-body emits no `'error'` unless something listens for it, so a promise settled on `'end'` never settles

**Trigger:** writing or reviewing code that wraps `http.request`/`https.request` (not axios) in a
promise, with listeners for `res 'data'`/`'end'` and `req 'error'`/`'timeout'` only.

**Rule:** settle on a path that every lifecycle reaches: the response headers (if the status is the
answer), `req 'error'`, and `req 'close'` as the backstop — behind one settle-once guard. Attach
`res.on('error')` explicitly. Bound the whole request with one **absolute** ref'd timer that calls
`req.destroy(err)` and is cleared on `req 'close'`; the `timeout` option is socket *inactivity*, and
every trickled byte resets it.

**Why:** measured on Node 22.23.2 with loopback probes. A server that sends headers and part of the
body and then destroys the socket produces `req 'close'` and `res 'close'` (`complete: false`) and
**no** `'error'` on either, so an `'end'`-settled promise hangs forever and a caller's failure
accounting never runs. With `res.on('error')` attached, the same close emits `ECONNRESET`
"aborted". A server trickling one byte every 400 ms held a 1000 ms inactivity timeout open for 4.8 s.
A silent server fired `'timeout'` and *then* `'error'`, so a promise without a settle guard rejected
twice and logged twice.

**Verify:** `tests/unit/analytics-transport.test.ts` contracts 4, 5 and 7; mutations M1 (no
deadline), M2 (settle on `'end'`) and M3 (no guard) redden them.

**Evidence:** 2026-09-29, analytics-transport-deadline design recon (the scratch probes are recorded in
the design plan's Problem table); fixed in `4d0623b`.

**Status:** active. The only raw request in `src/` is `src/analytics/transport.ts`; everything else
goes through axios, whose timeout is also an inactivity timer (the design's deferred sweep).

---

## G125 — A fresh `git worktree` has no `node_modules`, so a build there fails before it measures anything

**Trigger:** a plan step, a probe or a test drive that runs `git worktree add` by hand and then builds, tests or runs the built dist inside the new worktree. This does not apply to a pipeline script that applies `DEVWF_WORKTREE_SETUP` itself.

**Rule:** run the bindings' setup target (`npm ci`) in the fresh worktree before any build or test. Remove the worktree in a cleanup path that runs even when a step fails: `git worktree remove --force <path>`, then `git worktree prune`. Check that `git worktree list` is back to one entry.

**Why:** a worktree shares Git objects and refs, but not ignored files such as `node_modules`. A tree that builds in the primary checkout fails at the first package binary (`tsc`) in the new worktree. A failed step that skips the cleanup leaves `main` checked out elsewhere.

**Verify:** `git worktree add "$(mktemp -d)/w" main`, then `ls <path>/node_modules` gives nothing. `npm ci && npm run build` in the worktree succeeds. Remove the worktree afterwards.

**Evidence:** 2026-09-30, spacer-wake-recheck. Plan review codex-R2 found that T3 built `main` in a new worktree with no install step, and `.claude/dev-workflow.conf:31` sets `DEVWF_WORKTREE_SETUP="npm ci"` for the same reason. T3 ran with `npm ci` added and left one worktree.

**Extended 2026-11-12** (blitzortung-message-validation T1/T8): **the cheaper alternative, a copied base `dist/`, has its own trap.** `dist/utils/version.js` reads `../package.json` at import time, so a `cp -r dist <scratch>/base-dist` fails at the first import with `ENOENT … <scratch>/package.json`. Nest the copy as `<scratch>/base/dist` with `package.json` copied to `<scratch>/base/`. Packages still resolve upward to the repo's `node_modules`, as long as the scratch dir sits inside the repo. Take the snapshot **before** the first source change, since `npm run build` overwrites `dist/` in place.

**Status:** active.

---

## G126 — A claim scoped to one tool's enablement misses the composite that reaches the same upstream

**Trigger:** writing a user-facing statement (docs, `SECURITY.md`, a tool description, a config comment) of the form "only when tool X is enabled", "X is not in the default preset", or "disable X to avoid contacting service Y". This is sharpest for the lightning broker, geocoders and keyed services.

**Rule:** before you scope a data-flow claim to a tool, check whether `get_weather_summary` can reach the same handler through a section (`src/handlers/weatherSummaryHandler.ts`, the section `switch`). `ENABLED_TOOLS` gates *registration* of a tool, not its handler. The summary, which is in every preset, calls the sub-handlers directly. Scope the claim to the request ("when you ask for lightning, through the tool or the summary's lightning section"), or name both routes. Background work that *is* gated on the tool (lightning prewarm, `src/index.ts:89`) is the exception, and it should be named as such.

**Why:** a privacy or safety statement that names one route reads as complete. A user in the `basic` preset who was told "the lightning tool is not in `basic`" concludes that the broker is never contacted. Yet a `get_weather_summary` call with its lightning section sends that broker, over plaintext by default, the cells around the point. G85 is the argument-level cousin of this trap.

**Verify:** `grep -n "case '" src/handlers/weatherSummaryHandler.ts` lists the handlers the summary reaches. For each one, confirm that the claim you are writing also holds for the summary route.

**Evidence:** 2026-09-30, security-policy-accuracy. The T5 claim trace found T2's `SECURITY.md` lightning bullet scoped to `get_lightning_activity` and the `basic` preset, while `weatherSummaryHandler.ts:288-289` reaches `handleGetLightningActivity`. The bullet was rewritten in `806504b`.

**Status:** active.

---

## G127 — Optional credentials do not share one transport location

**Trigger:** writing or reviewing any sentence about how the optional keys travel ("keys ride the URL query string", "the key is in the URL"), or adding a new keyed service and copying an existing one's hygiene.

**Rule:** check each credential's transport at its service before you generalise. Today the NCEI token is a request **header** (`src/services/ncei.ts:93-96`), the FIRMS map key is part of the URL **path** (`src/services/firms.ts:171-174`), and the Google Pollen and Google Weather keys are URL **query** parameters. The hygiene rule (never log or throw a URL or raw axios error, fixed messages only) holds for all four. The exposure model does not: a header does not appear in a URL-shaped log line, and a path segment survives a query-string strip.

**Why:** "keys ride the query string" was true of the first keyed services and was then repeated as a project fact, including in the bindings' API-key-hygiene anchor. It made its way into a design plan, and it would have been published in `SECURITY.md`.

**Verify:** `grep -n -E "headers|params|\$\{key\}|mapKey|token" src/services/{ncei,firms,googlePollen,googleWeather}.ts`. Each credential's placement must match the sentence you are writing.

**Evidence:** 2026-09-30, security-policy-accuracy. Plan review codex-R2 corrected the design and the impl plan before T2 ran. `SECURITY.md` states all three placements (`ede0292`).

**Status:** active. The bindings' "API-key hygiene" review anchor still says the keys "ride the URL query string". That row is Dan's to correct.

---

## G128 — Proving an audit gate blocks: seed the dependency spec, read the severity audit reports, restore by copy

**Trigger:** proving that an `npm audit` gate (`publish.yml`'s "Audit shipped dependencies" step, `prepublishOnly`) fails when it should, or proving that its `--omit=dev` scoping lets a dev-only advisory through.

**Rule:** seed by changing the **dependency spec itself** (`npm pkg set dependencies.<pkg>=<old>`, or `devDependencies.<pkg>` for the scoping control), then `npm install --package-lock-only --ignore-scripts`, so `node_modules` and the build are untouched. `overrides` cannot do this for a package that is a direct dependency. Read the severity from the audit output, not from the advisory you looked up: pick the version by what `npm audit` reports at it. For the dev-only control, prefer a package that is not already in the tree's peer graph (`minimist`) over a downgrade of a toolchain package (`vitest`), whose exact peers turn a lockfile-only install into an `ERESOLVE`. `cp` `package.json` **and** `package-lock.json` before each seed and restore both from the copies (G27). Finish with `npm ci` and the gate.

**Why:** the impl plan cited GHSA-6w63-h3fj-q4vw for `fast-xml-parser@4.2.4`, but 4.2.4 is the version that advisory is *fixed* in. The seed worked only because other advisories (GHSA-8gc5-j5rx-235r, GHSA-jmr7-xgp7-cmfj) still cover it, and audit rated it **critical**. A probe built on the cited advisory alone would have "proved" a gate with an input it does not flag, and the probe would have passed for the wrong reason.

**Verify:** after the seed, `npm audit --omit=dev --audit-level=high; echo $?` is non-zero and names the seeded package. After the restore, `git diff --stat` shows no `package-lock.json` change.

**Evidence:** 2026-09-30, release-governance-gates T3 (`8ac3676`). Runtime seed `fast-xml-parser@4.2.4`: gate exit 1 and `npm run prepublishOnly` exit 1 after `tsc`. Dev seed `minimist@1.2.5` (critical, GHSA-xvch-5gv4-984h): plain `npm audit` exit 1, gate exit 0.

**Status:** active. Related: [G27] (restore by copy), [G66] (`npm audit fix` and the release cooldown), [G118] (`overrides` pins expire).

---

## G130 — Open-Meteo's `timezone_abbreviation` is a GMT offset, not a zone name

**Trigger:** rendering a zone label from an Open-Meteo response fetched with `timezone=auto` (forecast, nowcast, or any endpoint that echoes `timezone_abbreviation`).

**Rule:** do not print `timezone_abbreviation`. Derive the label from the IANA `timezone` with luxon (`DateTime.fromMillis(now, { zone }).offsetNameShort`), and accept that ICU's en-US data has no short name for many non-US zones (`GMT+2` for Europe/Berlin is correct output, not a bug).

**Why:** the field reads like a zone name, but Open-Meteo sends `"GMT-4"` for America/Detroit in daylight time, where a reader expects `EDT`. Fixtures copied from docs or older captures say `MDT` or `JST`, so a unit test built from them passes while the live render shows an offset.

**Verify:** `curl -s "https://api.open-meteo.com/v1/forecast?latitude=43.82&longitude=-84.77&minutely_15=precipitation&forecast_minutely_15=1&timezone=auto" | jq -r .timezone_abbreviation` — `GMT-4` or `GMT-5` means the entry holds.

**Evidence:** 2026-10-01, minutely-nowcast T2 live capture and T3 (`2fe2f9d`). The nowcast header uses `offsetNameShort` and renders `EDT`. The QA record shows `GMT+2` and `GMT+1` for Berlin and London.

**Status:** active. Lint candidate: no `src/` file should read `timezone_abbreviation` for display.

## G131 — A rewritten count that claims parity with the old code can diverge where the simulation never looked

**Trigger:** replacing a size or count that a selector compares against a budget (`tiles.size <= maxTiles`, a page count, a cap) with a derived count that a plan says is "exactly what the old code returned", where the old count included an element unconditionally.

**Rule:** before trusting the new definition, compare it with the **old implementation's own count** over the parameter range, the degenerate values included (`maxTiles = 0`, radius 0, precision 1), not only at the default the simulation used. Compile the old file from `main` to scratch (`git show main:<file>`, rewrite its relative imports to absolute `dist/` paths, `npx tsc --ignoreConfig --noCheck`) and diff the counts row by row. Where the two definitions disagree, the parity claim is the contract and the wording is the defect.

**Why:** a plan describes the count in words ("every tile whose centre lies in the clamped interval") and separately promises an invariant ("the same precision as before on every input"). The words drop an element the old code always counted, here the start tile, which the BFS adds whether or not its centre passes. At the default budget the dropped element never changes the comparison, so a whole-globe simulation reports `precisionChanged 0` and every fixture matches. Only a lock pinned at a degenerate budget sees it.

**Verify:** the function this entry was written for (`computeGeohashTilesBudgeted`) was removed on 2026-12-22 ([G308]). The rule stays general: for the change in hand, run the old and the new count over the whole parameter range, degenerate values included, and list every row that differs.

**Evidence:** 2026-10-02, lightning-antimeridian-bbox T2 (`c017f79`). The plan's rule 3 counted the start tile only when its centre fell inside the clamped box. `tests/unit/geohash.test.ts:254` (`maxTiles = 0` → precision-4 fallback) went red: the budget read 0 at precision 1, so the selector returned the precision-1 start tile. The rev-2 simulation had passed all 19,040 sweep rows at `maxTiles = 9`. A parity run against `main`'s compiled tiler, 32,382 rows, found 0 disagreements at or below 9 after the fix. Mutation M6 in `70e350b` pins it.

**Status:** active. Related: [G32], [G65] (settle what lies below the decision boundary), [G45].

---

## G132 — Changing a shared request seam's failure latency reaches every garnish caller of every public method above it

**Trigger:** a change that alters how long a shared service seam takes to fail (a retry ladder, a timeout, a backoff, a new fallback hop) in `makeRequest` or a sibling, where the plan classifies which callers are garnish and should opt out.

**Rule:** enumerate the opt-outs **by call site, not by method**. List every public method that reaches the seam, then every handler call site of each, and classify each site on its own: is its `catch` a silent degrade (garnish), or does it feed the primary answer (contract, or a fallback that feeds it)? The same method can be both. `getStations` is contract at `currentConditionsHandler.ts:407` and garnish (a timezone refinement in `try { … } catch { /* fallback timezone */ }`) at `alertsHandler.ts:206` and `marineConditionsHandler.ts:73`. A blanket "every other caller is contract" line is the defect.

**Why:** a plan finds the garnish sites it already knows about: the banner, the named optional sections. A garnish call that only refines a label sits in front of a contract call in the same handler, and nothing about it looks optional from the service side. Once the seam's ladder works, that call adds up to ~7 s to the contract tool on every outage before the tool even asks its real question.

**Verify:** `grep -n "noaaService\.\(getStations\|getGridpointData\|getGridpointDataByCoordinates\|getAlerts\|getPointData\)(" src/handlers/*.ts`. Each hit inside a silent `catch` passes `maxRetries` `0`, or the plan names why it keeps the ladder.

**Evidence:** 2026-10-02, retry-predicate-by-class. The impl plan's rev 1 listed the banner, fire-weather and severe/winter garnish sites, and called every other `makeRequest` caller contract. The cross-vendor prep review (copilot R1) found the two timezone-only `getStations` calls. They were folded in at rev 2, and T4 (`1fb7341`) passes `0` there. QA §5 observed `get_alerts` at 5 calls on a dead NOAA: 1 timezone attempt plus 4 for the contract ladder.

**Status:** active. Related: [G19], [G126] (the composite reaches the same seam).

---

## G133 — Fake timers turned on before a service is constructed fake its cache-cleanup interval, and `vi.runAllTimersAsync()` then never finishes

**Trigger:** a unit test that calls `vi.useFakeTimers()` in `beforeEach` **before** it constructs a service (`OpenMeteoService`, `NOAAService` or any service owning a `Cache`), and then drives a retry backoff or a sleep with `vi.runAllTimersAsync()`.

**Rule:** use `vi.advanceTimersByTimeAsync(<the longest backoff, e.g. 30_000>)`, not `runAllTimersAsync()`. Or construct the service before turning fake timers on, as `openmeteo-nowcast.test.ts` does. Start the promise under test **before** advancing the clock, and await it **after**. If you await first, a mutation that adds a sleep fails by hanging until the test timeout, not on the count assertion, so the mutation table records a timeout where it should record a reason.

**Why:** `Cache`'s constructor (`src/utils/cache.ts:42`) starts a repeating `setInterval` for cleanup. Under fake timers that interval is fake, so `runAllTimersAsync()` re-queues it forever and aborts with "Aborting after running 10000 timers". A test that built the service under real timers never sees this, so two files with the same shape can disagree.

**Verify:** in `tests/unit/retry-by-class.test.ts`, swap one `advanceTimersByTimeAsync(BACKOFF_BUDGET_MS)` for `runAllTimersAsync()`. The test errors with the 10,000-timer abort.

**Evidence:** 2026-10-02, retry-predicate-by-class T5 (`58a9679`). The subagent hit the abort and switched to `advanceTimersByTimeAsync(30_000)`. The orchestrator then reordered the banner test from await-then-advance to start-advance-await, and mutation M8 changed from a hang to `expected 1 call, got 4`.

**Also under fake timers (2026-10-11, `cba5964`):** `setImmediate` is faked too, so a "let the loop turn" hop written with it never fires. Take a real hop from `node:timers/promises` (`await setImmediate()` imported from there), which `vi.useFakeTimers()` does not patch. A service whose constructor arms a periodic pass on the fake clock fires its first tick one full interval after import, so for `BlitzortungService` a query at fake t=0 is first stale at `SUBSCRIPTION_IDLE_THRESHOLD_MS + SUBSCRIPTION_PRUNE_INTERVAL_MS` (the tick exactly at the threshold is not strictly greater).

**One mutation cannot fail on the count (2026-10-15, `b35988a`):** removing a retry ladder's bound (`retries < this.maxRetries`) makes the loop retry forever, so the promise never settles inside the advance and the test fails by vitest's 5 s timeout. Record that row as "red by timeout" and move on — it is the one mutation start-advance-await cannot turn into a count.

**Extended 2026-11-26** (`6b13129`, cache-config-eviction T4): **a large `advanceTimersByTime` runs the
sweep too.** A `Cache` built under fake timers with a "never" interval of `2_147_483_647` ms still
sweeps once the clock moves past about 24.8 days. A row that advanced a year to expire entries
passed under the mutation it was written to catch, because the periodic sweep, not `set`, removed
the entries. Keep every advance shorter than the cleanup interval when the test observes which
path removed an entry.

**Status:** active. Lint candidate: `runAllTimersAsync` in a file whose `beforeEach` calls `useFakeTimers` ahead of a `new *Service(`.

---

## G134 — A tool that imports `typescript` cannot run on TypeScript 7, and a scratch install with its own TypeScript hides that

**Trigger:** adding or upgrading anything that `require`s or imports the `typescript` package — typescript-eslint, ts-jest, ts-morph, a codegen script — or measuring such a tool in a scratch directory before adopting it. Also: a Dependabot PR that bumps the `typescript` entry.

**Rule:** since 2026-10-03 `package.json` carries two TypeScript entries on purpose. `@typescript/native` is `npm:typescript@7` and owns `.bin/tsc`; `typescript` is `npm:@typescript/typescript6`, the TS 6 API that tools read. Any probe of a TypeScript-API tool runs **in a copy of this repo's `package.json` and lockfile** (`git archive HEAD`), never in a bare scratch install, and its first two lines check `node_modules/.bin/tsc --version` (7.x) and `node -p "require('typescript').version"` (6.x). Install the lint packages with explicit `^` ranges: bare names let `eslint-import-resolver-typescript`'s optional peer on the old `eslint-plugin-import` pull `eslint` back to 9 and fail `ERESOLVE`. Never bump the `typescript` entry to 7; Dependabot is told to ignore its majors.

**Why:** TypeScript 7 is the native compiler and exports no JS API — its `"."` export is `lib/version.cjs`, and `require('typescript').createSourceFile` is `undefined`. typescript-eslint needs that API to **parse**, not only for type-aware rules: its peer range is `>=4.8.4 <6.1.0`, `npm i` fails `ERESOLVE`, an `overrides` entry cannot satisfy a peer, and under `--legacy-peer-deps` ESLint crashes with "typescript-eslint does not support TS 7.0". The ESLint design plan measured every finding in a scratch directory that installed its own TypeScript 5.9.3, so the parse failure was invisible until `/impl-plan` reran it against this repo's lockfile and halted.

**Verify:** `node -p "require('typescript').version"` prints 6.x and `./node_modules/.bin/tsc --version` prints 7.x; `npm run lint` exits 0.

**Evidence:** 2026-10-02/03, eslint-toolchain. The design's scratch probe (TS 5.9.3) versus the `/impl-plan` halt (`impl-halt.txt`, run `eslint-toolchain-20261002-231232`); T1 `246942a` installed the alias pair, verified by `npm ci` in a fresh worktree at T8.

**Status:** active. Retire when typescript-eslint admits TS 7 (typescript-eslint#10940) and the pair collapses to one `typescript` entry.

---

## G135 — A lint rule that reports zero has not been shown to run until a mutation makes it fire

**Trigger:** adopting or reconfiguring a lint rule whose clean result is the claim — `import-x/no-cycle`, any resolver-backed `import-x/*` rule, a `no-restricted-*` pattern, or any rule scoped by a `files` glob — and writing "0 violations" into a plan, a commit or a QA record.

**Rule:** before you record a zero, plant one violation on a real path and confirm the rule reports it and the exit code is non-zero; then restore by `cp` ([G27]). For `import-x` under TypeScript, extend `importX.flatConfigs.typescript` (with `createTypeScriptImportResolver()` as `import-x/resolver-next`): it supplies the settings that map a `'./x.js'` specifier back to `x.ts`. Without them the resolver finds nothing, so no edge exists and the cycle check is silent.

Know what the zero does not cover, too. Measured 2026-10-03 (diff review M1, reproduced): a cycle made only of `import type` statements, or only of bare side-effect imports (`import './x.js'`), passes. The first is erased at runtime and harmless. The second is a real runtime cycle, and `src/` has no side-effect imports today (`grep -rnE "^import '[.]" src` → empty). Plant a cycle whose imports **bind and use a value**.

**Why:** the ESLint design plan reported `import/no-cycle: 0` for the whole tree from a config that registered the plugin and set the resolver but did not extend the preset. A two-file cycle under `src/utils/` then also produced no report, which is the only thing that showed the zero was vacuous. With the preset the same mutation fails `Dependency cycle detected`, and the real tree's zero became a measurement. This is [G41] for lint rules: a check that cannot fail looks exactly like a check that passed.

**Verify:** create `src/utils/zzCycleA.ts` and `zzCycleB.ts` importing each other with `.js` specifiers; `npm run lint` exits 1 with `import-x/no-cycle`. Delete both files.

**Evidence:** 2026-10-02, eslint-toolchain design rev 1 versus the rev 2 probe; mutation proofs at T2 (`5fdc37b`) and on the finished tree at T8 (`.devdocs/archive/completed/qa-eslint-toolchain.md` §2). Also observed: ESLint 10 dropped the `unix` formatter from core, so `eslint -f unix` errors — use `-f json`.

**Typed rules in a throwaway config (2026-10-11, `7f67a51`; plan-review gemini R1):** a scratch flat config that names `@typescript-eslint/no-misused-promises` must `extends: [tseslint.configs.base]` — that registers the plugin and the parser. `parserOptions.projectService` alone leaves Espree as the parser and ESLint exits 2 on config, which is loud but easy to misread as "the rule failed". Run it with `--no-config-lookup -c <file>`. Expect two "unused eslint-disable" reports in `src/services/geocoding.ts` from such a run: their directives name rules the scratch config does not enable, so they are config artefacts, not findings. The committed config's positive control (2026-10-15, eslint-typed-rules `92cf6d8`): a bare promise call and a `setInterval(async () => …)` appended to `src/utils/finiteSample.ts` fire `no-floating-promises` and `no-misused-promises`; an un-awaited `expect(…).rejects` in `tests/unit/cache.test.ts` fires `no-floating-promises`; a `.ts` file in a new `tests/<dir>/` is a parse error ("not found in any of the provided project(s)"), the control that `tsconfig.eslint.json`'s include list cannot drift silently. Restore by `cp` ([G27]). Record: `.devdocs/archive/completed/qa-eslint-typed-rules.md` §2. A `--no-config-lookup` scratch probe also drops the repo config's `ignores`; that once parse-errored bare `tests` on the legacy `tests/*.ts` drivers and `tests/archived-cdo-tests/`. Both were deleted, with their ignores, on 2026-11-23 (dead-code-ungated-files `55afdcd`), so `tests/` now holds only included directories. The committed config's control for that door: a planted `tests/zz-ungated-probe.ts` fails lint with `The file was not found in any of the provided project(s)`.

**Status:** active.

---

## G136 — An await-split race reproduces live by starting the competing call from the log line just before the `await`

**Trigger:** a plan's live pass needs a base-tree positive control ([G108]) for a [G20]-shaped race — a read or delete split from its write by a network round trip — on a path driven by a long timer (the 15-minute lightning prune) or with no public seam to start the competing call at the right moment.

**Rule:** don't edit source and don't guess at sleeps. Copy the built `dist/` to a scratch directory, `sed` the interval constant down (e.g. `SUBSCRIPTION_PRUNE_INTERVAL_MS` → `5000`), and in the driver wrap the shared `logger` instance (`dist/utils/logger.js`, the same module object the service imports) so that when the log line emitted **immediately before** the `await` arrives, the wrapper starts the competing call synchronously. Use the same technique on base and branch so the only variable is the code. The scratch `dist` must sit under a directory whose `node_modules` resolves (inside the repo or the worktree), **and** must have a `package.json` beside it: `dist/utils/version.js` reads `../package.json` relative to the dist directory, which does not walk up the way module resolution does — copy the repo's `package.json` next to the scratch `dist` (noaa-openmeteo-connect-codes T3, 2026-10-16). The same holds for a [G10] byte-identity **baseline copy**: `dist/analytics/config.js` reads it too, and the base spawn throws `ENOENT` before `tools/list` without it — smoke-start the copy the moment it is taken (remote-http-transport T9, 2026-10-18).

**Why:** the window is one broker round trip — about 250 ms on the Blitzortung broker — and a timer-driven pass gives a driver no handle on when it starts. Starting from the log line puts the competing call inside the window every time, so the control reproduces on the first attempt rather than being recorded as *unobserved on base*.

**Verify:** `.devdocs/archive/completed/qa-blitzortung-prune-rejection.md` §2: on `1f145ab` the hook produced `All required geohashes already subscribed` then `remainingSubscriptions: 0` and a `null` coverage start; on the branch the same hook produced a re-SUBSCRIBE and a coverage start equal to the query's own stamp.

**Evidence:** 2026-10-11, blitzortung-prune-rejection T3 (`cba5964`). The plan expected the base control might not reproduce in two attempts; the log-line hook reproduced it in one.

**Status:** active. Related: [G20], [G108], [G37] (every driver ends in `process.exit(0)`, one at a time).

---

## G137 — A retry predicate that reads `causeCode` is inert unless the throw site passed the cause

**Trigger:** a retry ladder (or any branch) that tests `error.causeCode` on a `ServiceUnavailableError`, in a service whose `handleError` builds that error from a string message — `new ServiceUnavailableError(service, 'fixed text')`.

**Rule:** at every throw site the predicate must recognise, pass the underlying error as the **third** argument and keep the message: `new ServiceUnavailableError(service, 'fixed text', error instanceof Error ? error : undefined)`. Never pass the cause in place of the message: the two-argument cause-only form swaps the fixed text for the generic "temporarily unavailable" sentence. Test it by rejecting a **real `Error` carrying `code`** through the interceptor ([G70]); a plain `{ code }` object is not an `Error` and sets nothing.

**Why:** `causeCode` is set in the constructor only from an `Error` argument with a string `code` (`src/errors/ApiError.ts`, `ServiceUnavailableError`). Built from a string alone, it is `undefined`, so `causeCode !== 'ECONNABORTED'` is true for a timeout and the predicate retries exactly what it was written to skip. Nothing errors and the existing tests stay green; a test whose fixture bypasses the interceptor passes against the unchanged loop.

**Verify:** in `src/services/aviationWeather.ts`, drop the `cause` argument from the timeout branch of `handleError`. `tests/unit/metar-service.test.ts` `retry by cause code` goes red: `expected 1 call, got 4`.

**Evidence:** 2026-10-15, aviation-timeout-no-retry. The roadmap row called the fix "the one-line `causeCode !== 'ECONNABORTED'`"; the design found the timeout branch passed no cause, so that line alone would change nothing. Fixed in `00afa35` (cause passed at three branches, then read); mutation M1 in `b35988a` (predicate kept, causes dropped) went red on the count. NOAA and Open-Meteo already pass the cause; GeoMet decides by its own class.

**Status:** active. Lint candidate: a `new ServiceUnavailableError(` with a string second argument and no third, in a file whose retry predicate reads `causeCode`. Related: [G70], [G133].

---

## G138 — A per-service connection-code list drifts; an unlisted socket code becomes "Unknown error"

**Trigger:** writing or editing an error mapper in `src/services/` (a `toXError`, `toFeedError` or
`handleError`) that turns axios `error.code` values into fixed messages.

**Rule:** for "the connection failed before any answer", call `isConnectionFailureCode`
(`src/utils/connectionFailure.ts`), never an inline `error.code === '…' ||` chain. Map timeouts
first and separately; the set deliberately excludes them. Decide retry in the service, not in the
util. A unit test per newly mapped code asserts both the message and the request count.

**Why:** three alert services kept three copies of the list (GeoMet 7 codes, JMA 5, nationalCap 2),
and each fix landed in one file. An `EHOSTUNREACH` that a short list misses falls to the "Unknown
error occurred while contacting …" line. That reads as a server defect to the user, and a live smoke
test that follows G9 rethrows it. On 2026-10-15 a PAGASA outage did exactly that and stopped
`/release 1.34.7` at its gate. Under G64 the same failure in `publish.yml` would have come after the
tag.

**Verify:** `grep -rn "'ECONNREFUSED'" src/services/` lists only the services the plan
deliberately left on their own lists (nominatim, aviationWeather). A new hit is a new copy.

**Evidence:** 2026-10-15, plan `alert-feed-connect-codes`: `d5f5f67` (shared util; GeoMet moved
unchanged), `9091854` (JMA), `7d3b868` (nationalCap). Node reported `EHOSTUNREACH -113` for
PAGASA while `api.weather.gov` answered 200. 2026-10-16, plan `noaa-openmeteo-connect-codes`:
`371e914` moved NOAA and Open-Meteo onto the shared set. Their catch-all was already retryable, so
the five unlisted codes had been retried all along and only the message was wrong — measure a
service's catch-all before assuming its retry follows its list. 2026-11-10, plan
`alert-feed-body-shape`: `d67ebc0` moved MeteoAlarm onto the shared set with a class-keyed
`MeteoAlarmRequestError.transient`; its old two-code list had left `ENOTFOUND`/`ECONNREFUSED`
unretried and forwarded every other code's axios text. 2026-12-10, plan `metno-connection-codes`:
`b5abd806` (mapper) and `e0769b55` (tests).

**Status:** active. Two services still carry their own lists (nominatim, aviationWeather),
deferred because they throw `ServiceUnavailableError` and keep their own retry rules; ncei
and acis migrated earlier, environmentAgency on 2026-12-09 (`5010e9e4`). Lint candidate: a
`no-restricted-syntax` rule on an `'ECONNREFUSED'` literal under `src/services/`, once those two
migrate.

---

## G139 — Node's `fetch` silently drops a caller-supplied `Host` header

**Trigger:** a test that must send a specific `Host` to a local server — host-header / DNS-rebinding
validation, virtual-host routing, a reverse-proxy rule.

**Rule:** send that request with `node:http`'s `request()` and `headers: { host: '…' }`, never
`fetch`. For ordinary requests, configure the server under test so the `Host` that `fetch` derives
from the URL is the accepted one (for example a public URL whose hostname is `127.0.0.1`). Pair
every foreign-`Host` refusal with a positive control through the **same** client path carrying the
accepted `Host`, so the refusal is known to be the header and not the client.

**Why:** undici treats `Host` as a forbidden header and replaces it with the URL's authority, with
no error. A `fetch` test of "foreign Host is refused" therefore sends the loopback host and fails
(or passes) for the wrong reason, and a `fetch` with a custom `Host` to an app that validates it
403s every authenticated row.

**Verify:** `fetch('http://127.0.0.1:<port>/', { headers: { host: 'evil.example' } })` against an
echo server reports `127.0.0.1:<port>`; the same through `http.request` reports `evil.example`.

**Evidence:** 2026-10-18, remote-http-transport plan review `C-R1` (verified on Node 22.23.2);
the T6 contract file `tests/integration/http-app.test.ts` rows 7 and 9 (`4915e3a`).

**Status:** active.

---

## G140 — A "no request bytes on stderr" lock is vacuous under Vitest, and for most malformed bodies

**Trigger:** a test asserting that an express app (or anything using `finalhandler`) never writes a
request body, header or stack to stderr — the final-error-handler class of lock.

**Rule:** two conditions, both needed. **(1)** Run the code with `NODE_ENV` unset or `production`:
in a subprocess, `delete env.NODE_ENV` (Vitest sets `test`); in-process, assert on the **response
body**, which can go red, and record that the console assertion cannot. **(2)** Pick a malformed
body whose parse error quotes it: `[zqbody7731]` gives V8's `Unexpected token 'z', "[zqbody7731]"
is not valid JSON`; a truncated object such as `{"zqbody7731": ` gives `Unexpected end of JSON
input`, which quotes nothing, so the lock passes even with the leak path open.

**Why:** express's default error handler logs `err.stack` through `console.error` only when env is
not `test` (`express/lib/application.js`), so under Vitest the leak is silent. And the leak only
carries the sentinel when the parser's message does.

**Verify:** delete the final error handler in `src/server/httpApp.ts`.
`tests/integration/http-entry.test.ts` row 5 goes red on `zqbody7731`; with the body changed to
`{"zqbody7731": ` it stays green.

**Evidence:** 2026-10-18, remote-http-transport review `C-R5` (the `NODE_ENV` half) and T8
mutation (d) (the body half), `83a37ac`.


**V8 quotes only about the first 20 characters of the input** (Node 22.23.2):
`{"home": Zqsavedname6613 WA}` gives `Unexpected token 'Z', "{"home": Zqsavednam"... is not valid
JSON`. A long sentinel is cut off, the premise "the message quotes the sentinel" fails, and an
absence assertion without that premise passes vacuously. Keep the sentinel short and near the start
(`Zqnm6613`), and assert the premise first (2026-10-21, `3b9a5ea`, error-object-log-channel T2).
**Status:** active. Related: [G13] (the fixture must carry the secret), [G123].

---

## G141 — `npm install --save pkg@^x.y.z` moves an already-locked version; declaring a transitive dependency needs a hand edit

**Trigger:** promoting a package the tree already resolves transitively to a direct dependency
"at the range the parent already resolves", where the claim is that no resolved version moves.

**Rule:** do not use `npm install --save <pkg>@<range>`. Write the range into `package.json` by
hand and run plain `npm install`, which keeps every locked version that satisfies it. Then check
`git diff package-lock.json | grep '^-'` prints no removed version line, and `npm ls <pkg>` shows one
deduped copy.

**Why:** `--save` with a spec re-resolves the named packages to the newest version the range and
npm's `min-release-age` allow, upgrades the transitive copy to match, and writes the new version
back as the range. Nothing fails, the gate stays green, and a feature branch quietly carries a
dependency upgrade that belongs to Dependabot ([G66] for the cooldown half).

**Verify:** at `7b03773`, `npm install --save express@^5.2.1 jose@^6.1.3` wrote `^5.3.0` and
`^6.2.12` and moved express 5.2.1 → 5.3.0, jose 6.1.3 → 6.2.12, and a nested `content-type`
1.0.1 → 2.0.1. The hand edit plus `npm install` gave a lockfile diff of +91/−0.

**Evidence:** 2026-10-18, remote-http-transport T1 (`7ca0f3a`).

**Status:** active.

---

## G142 — The architecture-map check for a subdirectory module is satisfied by any same-named file in the map

**Trigger:** adding a module under an enumerated `src/<dir>/` whose basename already appears
elsewhere in `docs/ARCHITECTURE.md`'s map, or adding a top-level `src/<name>.ts` whose name matches an
existing `src/<dir>/<name>.ts` (`src/http.ts` and `src/config/http.ts`).

**Rule:** do not take the map check's silence as proof the subdirectory line exists. Plant the
control on **each** same-named line separately ([G41]) and read the line by eye.

**Why:** `scripts/check-doc-versions.sh` anchors the top-level arm (`^[├└]── <name>`), but the
subdirectory arm matches `(^|[^A-Za-z0-9_])<basename>` anywhere in the map block. Once the
top-level `├── http.ts` row existed, deleting the `config/` `http.ts` line no longer fired.

**Verify:** on `c185704`, delete `│   ├── http.ts …` under `config/` and run
`env -u FORCE_COLOR ./scripts/check-doc-versions.sh`: no `src/config/http.ts` line is printed.

**Evidence:** 2026-10-18, remote-http-transport T7; raised as plan-review copilot `P-R1` and
rejected there, confirmed here. Not fixed: the checker is risk floor F9.

**Status:** active. **Lint candidate:** match the subdirectory arm against its own `<dir>/` block,
or against `<dir>/<basename>` in the line's path form.

---

## G143 — "Refuses without binding" cannot be proved by checking the port after the process exits

**Trigger:** a fail-closed startup contract — "a refusal never binds the port" — tested on a
subprocess that refuses and exits.

**Rule:** probe the port **while the pre-bind step is still running**: hold the step open (an
issuer server that delays its metadata answer, a hook that blocks), connect to the configured
port, and expect `ECONNREFUSED`; then let the step fail and expect the refusal. Keep the post-exit
"port is free" check for leaks, not for ordering.

**Why:** a process that bound the port too early and then refused still exits, and exit frees the
port, so the post-exit check passes on the exact mutation it was written to catch (listen moved
ahead of discovery).

**Verify:** in `src/http.ts`, move `listen` ahead of `discoverIssuer`.
`tests/integration/http-entry.test.ts`'s bind-probe row goes red (`connected` vs
`ECONNREFUSED`); the seven post-exit port-free rows stay green.

**Evidence:** 2026-10-18, remote-http-transport T8 mutation (c), `83a37ac`.

**Status:** active. Related: [G41].

---

## G144 — A validator in front of a library check must be no wider than the check

**Trigger:** writing a config parser or input validator whose accepted values are later handed to
a library that validates them again — the MCP SDK's `checkIssuerUrl`, a router's path parser, a
URL allowlist.

**Rule:** read the library's own check and make the parser's accepted domain a **subset** of it,
then test one construction per accepted form plus one control the library refuses. A value the
parser accepts and the library throws on fails later, inside a constructor, past the point where a
fixed message can name the variable.

**Why:** the design allowed `http` issuers on any loopback literal and did not forbid a query or
fragment; `mcpAuthMetadataRouter` allows `http` only on `localhost` and `127.0.0.1` and throws on
either. `http://[::1]/issuer` would have passed the parser and crashed startup with the SDK's
message, which quotes the URL. Express 5's path parser is the same shape: `/mcp:v2` is a parameter.

**Verify:** `tests/integration/http-app.test.ts` row 5a constructs the app for every issuer form
`src/config/http.ts` accepts, and its control shows the router throwing for `http://[::1]/issuer`.

**Evidence:** 2026-10-18, remote-http-transport plan review codex `X-R1` / claude `C-R6`, `C-R7`;
`d7edbac`, `4915e3a`.

**Status:** active.

---

**Broadened 2026-11-28** (`7f09fb8`, aviation-weather-tool T2): normalisation is part of the check.
`'ı'.toUpperCase()` is `'I'` and `'ſ'.toUpperCase()` is `'S'`, so "trim, upper-case, then require
`/^[A-Z0-9]{4}$/`" admits `KıJK` as `KIJK`. Test the pattern on the input **before** a case or Unicode
normalisation step, and normalise only what passed.

## G145 — A configured URL compared as an exact-match credential must be canonical before it is documented as "exact"

**Trigger:** a config URL that becomes an exact string compare downstream — a JWT `aud`, an RFC
9728 `resource`, an allowlist entry — after it passes through `new URL()`.

**Rule:** refuse a value whose `new URL(raw).href !== raw` with a fixed message, or document and
advertise the normalised form. Never write "exactly as you configured it" over a `.href`.

**Why:** `URL.href` appends `/` to a path-less URL, lowercases the host and drops a default port.
The parser accepted `https://h.example.com`; the verifier demanded `aud=https://h.example.com/`;
three documents told the operator to mint the first form. Every request then got 401 `audience`.
The SDK's own `sameResource` tolerates one trailing slash, which hides the mismatch from any test
that goes through it.

**Verify:** `tests/unit/http-config.test.ts`, "refuses a public URL the URL parser would rewrite";
live, `https://localhost:18443` (no path) is refused at startup in 0.6 s.

**Evidence:** 2026-10-19, remote-http-transport diff review claude DR-C1 / codex DR-C1 (G145 in
both); fixed in `405b0f8`, shipped v1.35.0.

**Status:** active.

---

## G146 — A "stays up on stdin EOF" lock is only proved by a mutation that also reads stdin

**Trigger:** a contract that a long-lived entry must not stop when stdin is at EOF, tested by
spawning it with `stdio: 'ignore'` or a closed pipe.

**Rule:** the mutation that should redden the row is the stdio entry's wiring **plus** something
that reads stdin (`process.stdin.resume()` or a `data` listener). A listener-only
`process.stdin.on('end', …)` stays green, and that proves nothing either way.

**Why:** `'end'` fires only on a flowing stream. In a process that reads nothing the listener is
inert code, so it cannot stop the server. The real hazard in a container is a reader — a transport,
a library — that pulls the stream to EOF. Spawning with `stdin: 'pipe'` and closing it does not
change this: the inert listener still never fires.

**Verify:** remote-http-transport diff review, mutation M10 (listener only) green 12/12; M10b
(listener + `resume()`) red on `tests/integration/http-entry.test.ts` row 2.

**Evidence:** 2026-10-19, diff review claude (G146); copilot F1 proposed the inert form and was
rejected in triage row 8.

**Status:** active.

---

## G147 — A caught HTTP failure after headers are sent must still end the response

**Trigger:** an async Express handler that catches a rejection and answers with
`if (!res.headersSent) res.status(500)…`.

**Rule:** add the `else`: end the response (`res.end()`) or hand it to a final handler that does.
A replacement error body is illegal once headers are out, but leaving the response open is worse.

**Why:** with only the `headersSent` guard, a failure after the first byte leaves the client waiting
and keeps the per-request `Server` and transport alive until the client gives up. The final error
handler in `src/server/httpApp.ts` already ended the response; the route's own catch did not.

**Verify:** read `src/server/httpApp.ts`, the POST handler's catch. No test row: reaching the state
needs the SDK's transport replaced mid-body (triage row 5 judged a seam for it disproportionate).

**Evidence:** 2026-10-19, diff review codex DR-C4 (its G146); fixed in `5b7c5b1`.

**Status:** active.

---

## G148 — A pre-bind startup fetch over global `fetch` has no deadline of its own

**Trigger:** a fail-closed startup step that awaits a network answer before binding — issuer
discovery, a config fetch — through `fetch` or a library that calls it without a `signal`.

**Rule:** run the step under one deadline that **races** the fetch, not only signals it, and map
the timeout to the step's fixed refusal. Test it with a `fetchFn` that never settles and ignores
its signal.

**Why:** a peer that accepts the TCP connection and never answers is not a connection failure.
undici waits its 300 s headers timeout, and the MCP SDK's discovery sets no signal. The process
stays alive, unbound and silent, which a supervisor reads as "starting".

**Verify:** `tests/unit/oauth-discovery.test.ts`, "refuses, within the deadline, an issuer that
never answers"; live, a silent loopback issuer is refused at 10.6 s.

**Evidence:** 2026-10-19, diff review claude DR-C2 (its G147); fixed in `1969364`.
**The axios twin** (2026-10-19, http-request-deadline, `4f91b02`): the same rule applies to an axios
adapter. `src/utils/httpDeadline.ts` settles its own promise at the deadline and then aborts the
inner adapter; `tests/unit/http-deadline.test.ts` (a) runs it against an inner adapter that ignores
its signal, and dropping the race turns that row red.

**Status:** active.

---

## G149 — `engines` is a claim nothing tests: the floor it names may not start at all

**Trigger:** writing "runs on Node N" in a doc, raising or keeping `engines.node`, or adding a
dependency that ships ESM.

**Rule:** start both built entries on the `engines` floor before you state it — a throwaway
container is enough:
`podman run --rm --network none -v "$PWD":/app:ro,z -w /app node:18-alpine node dist/index.js`.
A claim about a Node version that nothing ran is a guess.

**Why:** `astronomy-engine` (added v1.18.0) ships an ESM build without `"type": "module"`. Node 20
and later load it through module syntax detection; Node 18 parses it as CommonJS and stops with
`SyntaxError: Unexpected token 'export'`. CI runs one Node version, so neither entry has started on
18 since v1.18.0, while `engines` said `>=18.0.0` and five doc lines said 18 was supported. The
HTTP entry's WebCrypto refusal for Node < 20 never prints either: Node 18.20 has
`globalThis.crypto.subtle`, and the import fails first.

**Verify:** the command above against `main` @ `7b03773` and @ `064f8bf` — the same `SyntaxError`;
with `node:20-alpine` (20.20.2) both entries start.

**Evidence:** 2026-10-19, v1.35.0 test drive Observation 1; docs corrected in `aba5046`; the
`engines` decision is RF-18's.

**Status:** active.

---

## G151 — A synthetic stack frame under `/home/<name>/` in a test fails `check-doc-versions.sh`

**Trigger:** a test fixture that fakes an `Error.stack`, a file path or a log line with an absolute
path, typically to prove the stack is kept out of a log.

**Rule:** use a non-home path (`/opt/app/x.js`). The script allows only the placeholders `/home/you/`
and `/home/user/`, and the container's `/home/node/`. Any other `/home/<name>/`, any `/Users/<name>/` and any Windows
user folder fails it.

**Why:** `./scripts/check-doc-versions.sh` fails on any committed home path, test files included, and
`/release` runs it. The gate (`build`/`lint`/`test`/`audit`) does not run it, so the fixture is green
on every task. It is caught only in the final docs task, or at release.

**Verify:** add a frame `at /home/<name>/x.js:1:1` (any real-looking name) to a file under `tests/` and run
`env -u FORCE_COLOR ./scripts/check-doc-versions.sh`. It prints `Home path in a committed file`.

**Evidence:** 2026-10-21, error-object-log-channel. The impl plan's T1 step 4 prescribed
a synthetic frame under `/home/<name>/`. It was written as told and caught by T4's doc check, then fixed in `bc0c53b`.

**Status:** active. Lint candidate: a `no-restricted-syntax` literal pattern over `tests/` would catch
it at the gate. Related: [G41].

---

## G152 — The release leak scan matches credential-shaped code and test fixtures, not only leaked secrets

**Trigger:** writing code or tests near proxy URLs, auth headers or keys — an empty-string
comparison on a field named for a credential, or a fixture URL whose userinfo password is one of
the scan's keywords.

**Rule:** run the bindings' leak-scan command (`orchestration-bindings.md`, *Release*) over
`git diff main` before the last commit, not at `/release`. Spell credential fixtures with a word
outside the scan's keyword list (`s3kr1t`, `p%40ss`), and test userinfo by truthiness
(`proxy.username || proxy.password`) rather than comparing it with the empty string.

**Why:** the scan matches one of four keywords followed, on the same line, by any run of non-letters
and then `=` or `:`, and the bindings make **any** hit a stop. An inequality against `''` puts `!=`
after the keyword; a loopback fixture URL puts `@127.0.0.1` and then the port colon after it. The
gate never runs the scan, so both pass every task and stop the release. Prose that quotes such a
line hits too — describe the shape, as this entry does, rather than pasting it.

**Verify:** add a line comparing a `.password` field with `''` to any file on a branch and run the
bindings' scan; it prints that line.

**Evidence:** 2026-10-21, proxy-socket-release T4: the scan hit `src/utils/proxyTunnel.ts`'s
userinfo check (reworded in `935e69f`), T2's fixtures used `s3kr1t` because the plan's keyword
would have hit, and the first draft of this entry hit three times.

**Status:** active. Lint candidate: the same regex as a gate step (or a `check-doc-versions.sh`
row) would move the stop from `/release` to the task that wrote it.

---

## G153 — A fix that turns its own pinned-limitation row red must flip that row in the same commit

**Trigger:** a plan that fixes a behaviour an existing test pins as a KNOWN LIMITATION (a row
asserting the bug), with the flip scheduled in a later task than the fix.

**Rule:** the flip of the limitation row belongs to the commit that makes it red — the fix's task.
A plan that puts the fix in Tn and the flip in Tn+1 cannot commit Tn green. Move the flip (and the
file header that describes the limitation) into the fix's commit; leave new rows and mutations to
the later task.

**Why:** a limitation row is an F12 lock written to go red when the bug goes away. The task graph
sees "mechanism" and "proof" as separate phases and splits them, but the gate does not.

**Verify:** in the plan, find the task that flips any `KNOWN LIMITATION` row; it must be the task
whose change makes the old assertion false.

**Evidence:** 2026-10-21, proxy-socket-release: T3 (`130f1a7`) made the silent-proxy child exit, and
the T4-scheduled flip had to land in T3's commit.

**Status:** active. A `/impl-plan` check candidate rather than a lint.

---

## G154 — A per-tool budget read at one transport seam does not bound a transport that never reads it

**Trigger:** adding or changing a per-tool-call limit (`src/utils/toolBudget.ts`) at one shared
seam, or adding a tool or a `get_weather_summary` section whose awaited work goes through some other
transport: `mqtt`, raw `http`/`https`, `fetch`, a callback subscription, or a plain timer.

**Rule:** list the work each dispatch arm and each summary section awaits, grouped by transport.
Each transport either reads `remainingToolBudgetMs()` and bounds its own waits, or is named as a
user-visible exception. For a shared connection, bound the **caller's wait**, never the connection:
read the budget once at entry, race the wait against the remainder, and leave the connection's own
timer alone. Pre-warm and later queries share that connection.

**Why:** `AsyncLocalStorage` carries a deadline value, but it interrupts nothing. The axios adapter
honours the budget; an MQTT connect and its collection sleep did not. A summary that reached
`lightning` after the budget was spent could wait another 40 s. The design had excluded "the MQTT
connect" as non-axios traffic without tracing which tool calls await it.

**Verify:** in `getLightningStrikes`, replace `if (budget === 0)` with `if (false)`. Lightning (a)
in `tests/unit/tool-budget-lightning.test.ts` and (e) in `tests/unit/tool-budget-dispatch.test.ts`
go red.

**Evidence:** 2026-10-21, tool-time-budget. Codex plan review R1 found it, the plan was amended, and
it landed in `dd53ef3`/`e521b4b`.

**Status:** active. Retry-backoff and request-spacer sleeps read the budget (`backoffFitsToolBudget`, `RequestSpacer.reserve`), so no bounded-exception note is owed for them (2026-12-02, `.devdocs/plan-retry-sleep-tool-budget.md`). Related: [G19] (the summary's second path), [G132] (a seam change reaches
callers nobody listed; this is the converse: a seam misses callers on another transport), [G195] (the same rule for a shared request).

---

## G155 — A factory-level fake-timer test needs one monotonic clock that moves with the faked timers

**Trigger:** a unit test that drives the real factory or a real service under
`vi.useFakeTimers`, while the code reads `performance.now` (the tool budget, `RequestSpacer`), and
the test spies that clock.

**Rule:** three things, each found by a red run.
- Derive the spied `performance.now` from the faked `Date`
  (`perfBase + (Date.now() - dateBase)`), not from a `t` you set before
  `advanceTimersByTimeAsync`. Work started mid-advance then reads the time its timer fired at.
- Keep that clock **monotonic across tests**, and measure each test from its own `start`. The
  Nominatim `RequestSpacer` is per process and remembers its last start.
- Before you advance the clock, wait for a dynamic `import()` (`loadMqtt`) to land. Poll on a
  **real** `setImmediate`, which also means you leave `setImmediate` out of `toFake`, because the
  in-memory MCP transport defers work there.

**Why:** a hand-moved `t` jumps to the end of the tick before any timer fires. A request started by
that tick's first timer then sees the whole tick already gone, and gets a budget (or a spacer slot)
that is too short. A clock that restarts at 0 per test makes the spacer wait out the previous
test's timeline: `get_alerts` passed alone and failed after the summary test. A dynamic import
resolves over more microtasks than a short flush gives, so the subscribe landed inside the next
tick, and the collection sleep measured from a `t` that had already moved.

**Verify:** in `tests/unit/tool-budget-dispatch.test.ts`, remove the `perfBase = …` line from
`afterEach`. (b), (d) and (e) fail when run after (a). (b) passes alone (`-t "NOAA"`). Verified 2026-10-21.

**Evidence:** 2026-10-21, tool-time-budget T2 (`dd53ef3`) and T3 (`e521b4b`); tracker NOTEs.

**Second trap (2026-12-02, retry-sleep-tool-budget T1–T4, `f353e8a`…`51afd03`; forecast-metno-hedged-handoff DR-1):** `runWithToolBudget` reads the injected `now` **once, at start**, to set `deadlineAt`. A clock that is constant, or offset from the start (`now: () => BUDGET - left`), always reports the full budget. To fake "N ms left", start the clock at 0 and move it forward **inside** the run. Three subagents and one test drive hit this in one day.

**Status:** active. Related: [G133] (fake timers before a service is constructed).

---

## G156 — A stale `eslint-disable` directive is a warning, so `npm run lint` exits 0 with one in the tree

**Trigger:** removing the code an `eslint-disable` directive excused, or reading a green `npm run lint` as proof that no stale directive is left.

**Rule:** read the lint output, not the exit code. Any `Unused eslint-disable directive` line, or any `✖ N problem` line, is a failure here, whatever the exit code is. When you delete the code a directive excused, delete the directive in the same edit.

**Why:** `package.json`'s `lint` is `eslint .`, with no `--max-warnings 0`. `eslint.config.js` sets no `linterOptions.reportUnusedDisableDirectives`, so ESLint 10's default severity applies, and that default is `warn`. CLAUDE.md's Linting section says unused directives "fail the run". They do not. A directive whose reason is no longer true then stays in the tree, and the gate passes.

**Verify:** append `// eslint-disable-next-line no-console -- probe` and `export const zzProbe = 1;` to `src/utils/finiteSample.ts`. `npx eslint src/utils/finiteSample.ts` prints `warning  Unused eslint-disable directive` and `✖ 1 problem (0 errors, 1 warning)`, and exits **0**. Restore by `cp` ([G27]).

**Evidence:** 2026-10-23, wall-clock-test-asserts T2 (`453822c`) positive control and the orchestrator's probe on `src/`. Both reported a warning and exited 0.

**Status:** active. **Lint candidate:** set `linterOptions: { reportUnusedDisableDirectives: 'error' }` in `eslint.config.js` (or add `--max-warnings 0` to the `lint` script), then retire this entry and correct CLAUDE.md's Linting sentence. Related: [G135] (a lint zero needs a mutation to mean anything).

---

## G157 — The Open-Meteo archive is gapless worldwide, so no real coordinate reaches the normals not-found path

**Trigger:** a plan or test drive that wants to show `DataNotFoundError` from `OpenMeteoService.getClimateNormals` live, or the `No climate normals for <Mon D> at this location` note, by probing an "all-null" point such as open ocean or a pole. Also any doc sentence that names such places as where the note appears.

**Rule:** treat the not-found normals path as **unit-proven only**. Prove it through `tests/unit/normals.test.ts` with a rejected `DataNotFoundError`, and record in the QA record that it is unreachable live. In user docs, describe it by its cause (too few samples in the 1991-2020 record for that date). Never name example places ([G46]).

**Why:** a slot is null only with fewer than `NORMALS_MIN_SAMPLES` (15; 6 for Feb 29) samples (`src/utils/normals.ts:91-97`). The archive serves ERA5, which is a reanalysis with no gaps over ocean or ice. The "open ocean answers 200 with all-null arrays" rule in CLAUDE.md is true for pollen, flood and ensemble probability. It is not true for the archive. The design plan and T4 of normals-failure-wording both assumed it was, and the docs would have published an unproven place claim.

**Verify:** `curl -s 'https://archive-api.open-meteo.com/v1/archive?latitude=0&longitude=-160&start_date=2000-07-15&end_date=2000-07-16&daily=temperature_2m_max,temperature_2m_min,precipitation_sum'` returns finite values. Do the same at `latitude=-90&longitude=0` and `latitude=90&longitude=0`. If any of them returns `null`, this entry is stale.

**Evidence:** 2026-10-30, normals-failure-wording T3. `get_forecast include_normals:true` at `0, -160` rendered `**Normal High:** 80°F`, and the three-point curl above was complete. Dan ruled the not-found note unit-proven only (plan rev 3). The T4 docs (`0a1ef0f`) name no places.

**Status:** active. Related: [G10] (the hourly archive limit that this probing also hits), [G46].

---

## G158 — `clearServiceCaches()` clears only NOAA and Open-Meteo, so a dispatch test's other-service cache leaks between tests

**Trigger:** a unit test that drives `createWeatherServer` over `InMemoryTransport` (the
`upstream-failure-iserror-dispatch.test.ts` harness) and stubs a service *other than* NOAA or
Open-Meteo, e.g. `MeteoAlarmService.prototype.makeRequest`, with more than one test in the file.

**Rule:** do not rely on `clearServiceCaches()` in `beforeEach`/`afterEach` to isolate those tests.
The factory's services are module-scope singletons, and `clearServiceCaches()`
(`src/server/weatherServer.ts`) calls only `noaaService.clearCache()` and
`openMeteoService.clearCache()`. Pin `CACHE_ENABLED='false'` in the file's `vi.hoisted` env (it is
read at import by `src/config/cache.ts`), or give each test a distinct cache key.

**Why:** an answer cached by one test is served to the next with no request. The next test's
`makeRequest` spy then counts 0, or it renders the earlier answer, and whether a row passes depends on
the order of the tests. A mutant that caches a wrong `[]` leaks it the same way, so the mutation reddens
rows it never reached. The rows also pass in file order and fail when shuffled.

**Verify:** `grep -n -A4 "export function clearServiceCaches" src/server/weatherServer.ts` — while
it names only NOAA and Open-Meteo, this entry holds.

**Evidence:** 2026-11-10, alert-feed-body-shape T5 (`596fe70`). The subagent's mutation run showed
`MeteoAlarm cache hit` in a later row, and its positive control had to stay last to pass. Pinning
`CACHE_ENABLED=false` made the file pass under `--sequence.shuffle` and narrowed the mutation's red
rows to exactly the two it reaches.

**Evidence (2):** 2026-11-30, shared-pull-budget T5 (`c9b250d`): a National CAP refresh now
finishes after its caller leaves and caches its list, so `tool-budget-dispatch` (g) answered from
(f)'s cached Indonesia list. The test carries its faked clock past the 5 min alerts TTL instead.

**Status:** active. Since 2026-11-23 (`438c00d`) the function's own docstring states this limit and that it has no production caller. Fix candidate: make `clearServiceCaches()` clear every factory service. That is a
`src/` change with its own plan. Related: [G70] (stub at the factory's prototype), [G45].

---

## G159 — A lifecycle filter cannot act on a record the normaliser already discarded

**Trigger:** adding or changing a lifecycle rule that reads alert-level fields: CAP `Cancel`, `Update`
supersession, `references`, `status`. The rule sits behind a parser or flattener that requires a render-shape block
(CAP `info`) for every record. In this repo that is `flattenCapAlert` (`src/utils/capParse.ts`) and MeteoAlarm
`parseFeed` (`src/services/meteoalarm.ts`), in front of `filterCapLifecycle` (`src/utils/capActiveFilter.ts`).

**Rule:** keep a lifecycle-only record through normalisation before the render-shape requirement applies. Keep
the condition narrow (identifier **and** the lifecycle `msgType` **and** non-empty references), so a malformed
record stays an unusable shape. Test the rule through each real ingestion seam, `parseCapDocument` →
`flattenCapAlert` → filter and `MeteoAlarmService.getWarnings`, not only with hand-built normalised fixtures. A
normalised fixture proves the filter, not that production can reach it.

**Why:** CAP 1.2 lets a cancellation stand alone, with no `info`. A renderer needs `info`, so normalisers drop
records without it, and the downstream filter is then correct and unreachable. The planned `Cancel` rule would
have shipped with green tests and fixed nothing for that shape. Keeping such a record also moves a count: an
info-less national CAP document was a shape failure counted in `unavailableCount`, and is no longer one.

**Verify:** `npx vitest run tests/unit/cap-active-filter.test.ts -t "ingestion"`. Then restore either parser's
no-`info` early return. That route's ingestion test must go red.

**Evidence:** found by the codex plan review (R1) of `plan-alert-territory-trim-cancel`, 2026-11-11, before any
code was written. Fixed in `22a3ca3`. No live feed sent an info-less `Cancel` on 2026-11-11 (38 MeteoAlarm feeds,
SACHET, BMKG).

**Status:** active. Related: [G6] (read-time filter over the cached set), [G45] (a mutation goes red only where the
contract can reach it), [G48].

---

## G160 — A boundary test that imports the threshold constant moves with the mutation, so the mutation survives

**Trigger:** writing a boundary row ("accepted exactly at the limit", "rejected one past it") for a threshold the
module exports as a constant: a skew, a cap, a byte limit, an interval. Mutating that constant is a row in the
mutation table.

**Rule:** build the boundary fixture from the **literal** value the design settled (`300000`, not
`STRIKE_FUTURE_SKEW_MS`), and add one assertion that the exported constant equals that literal. The import may
stay for readability elsewhere in the file. The boundary rows must not read it.

**Why:** a fixture computed as `now + CONSTANT` tracks any change to `CONSTANT`. Set the skew to 0 and the
"exactly at the skew" fixture becomes `now + 0`, which the mutated code still accepts. The test stays green over
the precise regression it was written to catch, and the mutation table reports a survivor that looks like a weak
test rather than a self-referential one.

**Verify:** mutate the exported constant (`STRIKE_FUTURE_SKEW_MS = 0`) and run its test file. The boundary row
must go red, and so must the literal-equality assertion.

**Evidence:** 2026-11-12, blitzortung-message-validation T2 (`6e9acb5`). The skew → 0 mutation passed
`tests/unit/strike-buffer.test.ts` until the boundary rows were rewritten to the literal `300000`, with an added
assertion on the constant. A curation read of the same file found the identical shape on
`STRIKE_PAYLOAD_MAX_BYTES`: the oversize rows build from the constant, and a cap of 100000 passed them all. It was
pinned to `4096` in `424666c`, after which that mutation goes red.

**Second shape — a caller's own literal default.** When a caller keeps a literal default for a value the
module now owns (`maxEntries: number = 500` in the handler, `GRIDPOINT_MAX_ENTRIES` in the module), mutating the
module constant never reaches that path: the caller passes its own `500`, and the lock stays green. Default the
parameter to the exported constant, so the cap has one source. Evidence: 2026-11-14, fire-weather-units-interval
T4 (`967a82b`): M8 (`GRIDPOINT_MAX_ENTRIES = 499`) survived `forecast-severe-weather-probability.test.ts` until
`getMaxProbabilityFromSeries` defaulted to the constant.

**Third shape — a set-valued constant.** A test that builds its "each required member missing" rows by mapping
over the exported set shrinks with it: drop a member from the set and its row vanishes rather than going red.
List the members literally in the test. Evidence: 2026-11-25, wildfire-feed-envelope T1 (`b42d1ad`):
`FIRMS_REQUIRED_COLUMNS` minus any one column passed until the 3-of-4 rows used a literal list; all four
mutations then went red.

**Fourth shape — the caller supplies the window.** A reader's own boundary tests pass while its caller hands it a
shorter window. Put a value between the shorter and the right limit in a test of the caller. Evidence: 2026-12-24,
severe-weather-words diff review `codex-M1`: 24 h in place of 48 h for the lightning levels turned nothing red.

**Status:** active. Lint candidate: flag a test that both imports an exported numeric constant and uses it in an
arithmetic fixture expression. Related: [G65] (where mutation rows come from), [G45].

---

## G161 — A bare `vitest` entry point runs every configured project, opt-in ones included

**Trigger:** adding an opt-in Vitest project (`live`, or anything that must not run by default)
while any `package.json` script, workflow step or doc command still runs bare `vitest`,
`vitest run`, `vitest --ui` or `vitest --coverage`.

**Rule:** scope every non-opt-in entry point to the default projects by name
(`--project unit --project integration`), and give the opt-in project its own named script
(`test:live`). Enumerate **every** script that invokes `vitest`, not only `test`: watch and UI
mode run an initial pass over the selected projects, so a scoped `test` beside a bare
`test:watch` still sends live traffic from an ordinary developer command.

**Why:** Vitest has no notion of a default-off project. A bare invocation selects all of them.
The plan for live-test-isolation scoped `test` and `test:coverage` and deferred `test:watch` and
`test:ui` on the claim that they "run nothing on their own"; the plan review caught it (codex-R1).

**Verify:** `grep -n 'vitest' package.json` — every script except the opt-in one names its
`--project`s. `npm run test:watch -- --run` prints only the default projects' files.

**Evidence:** 2026-11-13, live-test-isolation plan review codex-R1, fixed in T1 (`ffcc939`).
Side finding: `test:ui` cannot start at all here, because `@vitest/ui` is not installed; its
scoping was checked by reading the script, not by running it.

**Status:** active. Lint candidate: a unit test that reads `package.json` and fails on a `vitest`
script with no `--project` other than `test:live`. Related: [G9].

---

## G162 — A wall-clock string through `new Date` is read in the server's zone

**Trigger:** rendering a date or time from, or taking a calendar day from, a string that names a
**wall clock** rather than an instant: an Open-Meteo `daily.time[]` (`YYYY-MM-DD`), `hourly.time[]`
or scalar `current.time` (`YYYY-MM-DDTHH:MM`, no offset, `timezone: 'auto'`), or any other
date-only string. The shapes are `new Date(s).toLocaleDateString()`, `.toLocaleString()`,
`.getMonth()`, `.getDate()`. When you **survey** for this class, include the scalar
`current.time` renderers, not only the `daily`/`hourly` arrays.

**Rule:** a wall-clock string never meets a process-zone read. To display one, use
`formatWallClockDate` / `formatWallClockDateTime` (`src/utils/timezone.ts`). They read the string
as UTC and print with `timeZone: 'UTC'` in `en-US`, with the month as a word. To take
the location's calendar day, use `getDateComponents(iso, timeZone)` (`src/utils/normals.ts`) with
the location's zone. An *instant* (an offset or `Z`) needs the location's zone too, never the
server's (`formatInTimezone`). A test pins this by switching `process.env.TZ` at runtime (Node
honours it in-process). Restore it by `delete` when it was unset, because assigning `undefined`
sets the string `"undefined"`. Assert a New York sentinel (`new Date('2024-03-05').getDate() === 4`)
so a switch that silently failed cannot make the zone rows vacuous.

**Why:** `new Date('2024-03-05')` is UTC midnight, so west of UTC it prints `3/4/2024`. A naive
`'2024-03-10T02:00'` parses as server-local, and in the server's spring-forward hour it prints
`3:00:00 AM`, colliding with the next sample. Every test machine and CI runner sits in one zone,
so the defect is invisible to a suite that never switches zone: it shipped in
`get_historical_weather` headings, the normals day on five paths, and the air-quality observation
time. The design survey of RF-25 searched the `daily`/`hourly` arrays and missed the scalar
`current.time` site in `airQualityHandler.ts`. The plan review caught it (codex-R1).

**Verify:** `for z in UTC America/New_York; do TZ=$z node -e "console.log(new Date('2024-03-05').toLocaleDateString())"; done`
prints `3/5/2024` then `3/4/2024`. `grep -rnE "new Date\((weatherData|data|response|forecast)?\.?(daily|hourly|current)" src/`
should find no display or calendar read.

**Evidence:** 2026-11-14, plan-date-only-zone-shift (RF-25): T1 `2d122aa` (display helpers, historical
and air-quality sites), T2 `242f592` (`getDateComponents` with a required zone). Live: on `main`
under `TZ=America/New_York`, every historical daily heading was one day early on 8 of 8 probes. The
branch was byte-identical across three zones (`qa-date-only-zone-shift.md`). Out of scope and filed
separately: NOAA-path instants still print in the server's zone (`historicalWeatherHandler.ts:304`,
`:334`; `snow.ts`), and the fire-season month (`fireWeather.ts:217-218`, run-order row 81).

**Status:** active. Lint candidate: an ESLint `no-restricted-syntax` on `new Date(<member>.time…)`
followed by a `toLocale*`/local-getter call in `src/handlers/`. Related: [G75].

---

## G163 — An NWS gridpoint series starts at the forecast period, not now, and carries its own units

**Trigger:** reading any series under `forecastGridData` `properties` (`mixingHeight`, `transportWindSpeed`,
`probabilityOf*`, `waveHeight`, `windSpeed`, `snowfallAmount`, …): taking "the current value", filtering by a
window, or printing a value with a unit name.

**Rule:** a series is a list of `start/duration` intervals. Read it through `src/utils/gridpointSeries.ts`:
`valueAt(series, nowMs)` for the value now, `maxOverlapping(series, from, to)` for a window. Never `values[0]`,
never the first non-null entry, and never a filter on the start alone. Convert from the series' own `uom`. An
unexpected `uom` leaves the line out rather than printing a guessed unit.

**Why:** the first interval is the start of the grid's `validTimes`, 7 to 18 hours before the request at every
office read on 2026-11-14 and 15. So `values[0]` is stale on every call, not in a rare sample. Durations run
from `PT1H` to `P8DT6H`, so a start-only filter drops a period already in progress. NWS publishes heights in
metres and speeds in km/h. A comment that asserted "already in feet" was wrong for the life of the feature, and
the printed mixing height was 3.3 times too low.

**Verify:** `grep -rnE "for \(const entry of series\.values\)|= entry\.validTime\.split\('/'\)" src/`
names the readers that still select by position or by start. Since 2026-12-22 it prints nothing. **The exemption for
`src/utils/snow.ts` ("accumulation over a window, a different question") is withdrawn: it was the same question.** A
start-only filter left out the snow period in progress and counted the last one whole. A sum over a window goes
through `accumulationInWindowMm` (`accumulationInWindow` when the sum is printed with dates), which weights each period by its overlap and skips a gap; use
`allocatePeriodPrecipitationMm` when a gap must give no value at all.

**A key with an empty list is not 0.** NWS sends the 11 wind, gust and tropical probability series as `{"values": []}` (40 of 40
windy gridpoints, 34 offices, 2026-12-23). `maxOverlapping` gives `null` for them. A `?? 0` there turned "not published" into "no
chance", and the answer was silent: keep the `null` and name the series as unknown.

**Evidence:** 2026-11-14, fire-weather-units-interval: T1 `633276d` (the module), T2 `aad79ca` (fire weather),
T4 `967a82b` (severe-weather window). Live: nine offices on 2026-11-14 and the T6 read
(`qa-fire-weather-units-interval.md`). Boulder printed `150 ft` where the current interval was about 2,400 ft.
2026-11-24, marine-current-interval: T2 `2cabeb2` (the NOAA marine reader). Lake Huron printed 2.1 m of waves
where the current interval said 0.9 m.


2026-12-22, snow-ice-current-period: live, Jackson printed 0.4 in for one day where the overlap sum was 0.52 in, and
Stevens Pass 8.9 in for two days against 7.90 in. A review saw Vail at 4.1 in against 5.9 in during a storm.

**An office with no forecast fills the series with `0`; it does not leave it empty, 2026-11-25**
(marine-placeholder-zero, `5adc9c5`). A marine series the office does not forecast arrives as zeros over the
whole grid: one interval (MTR/87,106), four (TBW/71,98), or beside a varying height (AKQ/89,58 period and
direction). Every land cell inside the Great Lakes and bay boxes read this way on 2026-11-25. `valueAt` returns
that `0` correctly, so the reader cannot tell "not forecast" from "flat calm" at one instant. Ask the whole
series with `isAllZero` before reading the value now, and read the series as absent when it is all zero. A
`0` inside a varying series is a reading. A quantity that cannot physically be zero (a wave period) is absent
at any position. Do not apply this to `valueAt` itself: zero is a real constant for snowfall and precipitation
probability.

**`windChill` has no gaps: a calm or warm hour carries the air temperature, not `null`.**
2026-11-30, noaa-forecast-thermal-stress T5 (Fairbanks AFG/492,119): 71 values, 0 nulls, the first
values equal to `temperature` to the last digit. So "is a published wind chill present for this
day" is true almost everywhere a grid publishes the field, and a band off it reads "wind chill"
in calm air, where a computed value would read "air temperature … in calm air". That matches the
current-conditions NOAA path, which bands off the station's published value. Do not treat a
non-null `windChill` as evidence of wind, and do not write a fixture whose calm hours are `null`
and then call it the live shape.

**A `wmoUnit:` prefix satisfies a substring unit test.** 2026-12-02, snow-units-metric (plan triage
`codex-R1`). `extractSnowDepth` classifies `snowDepth.unitCode` with `includes('cm')`, then
`includes('m') && !includes('mm')`. The `wmoUnit:` namespace itself contains an `m`, so any namespaced code the
first branch does not catch (an unknown one, or a spelled-out `wmoUnit:millimeter`) lands in the metre branch
and is multiplied by 1,000. Every code NWS sends today (`wmoUnit:cm`, `m`, `mm`) classifies correctly, so no
live output is wrong. Compare the whole code (`=== 'wmoUnit:mm'`), as the two gridpoint readers now do, and
never a substring. A test fixture for the fallback must use a code with no `m` in it, or it tests the metre
branch.

**A series can also end before the forecast does.** 2026-12-23, snow-ice-grid-end: 28 places at 26 offices. Ten offices
publish snow and ice for 61 to 91 hours, three in Alaska for 151, the rest for 175, while Boston's rain series went on for
176 hours. So one series does not stand in for another, and a sum printed with dates must take its last date from the
series (`accumulationInWindow`), not from the requested days.

**A level is not a chance.** A level series has its own scale: NWS lightning activity level 1 means no
thunderstorms, and six Alaskan grids held only a 1 (2026-12-23, severe-weather-words).

**A level belongs to the wet hours only.** 2026-12-27, us-snow-level: `snowLevel` is read only while the precipitation
series is above 0. The level of a dry hour says nothing about the snow that falls in another. When you judge whether an
all-zero series is a fill, a nonzero entry proves that the series varies only when it is itself usable: one damaged
entry made a fill look like a reading, and the answer said "0 m above sea level" (diff review `codex-B1`, `3fa57e85`).

**Status:** active, **extended 2026-12-02** (`uom` guard on the two snow readers, `4f48cd7`; the substring note
above). Verify line re-run 2026-12-22: no match. Lint candidate: `no-restricted-syntax` on `.values[0]` of a `GridpointDataSeries`. Related:
[G162], [G69], [G56].

---

## G164 — A live driver that wraps `require('axios')` patches the CJS instance; the ESM dist uses another

**Trigger:** a throwaway driver under `.claude/scratch/` that imports the built `dist/` (ESM) and wraps or
counts `axios.get` / `axios.create` to prove a request was or was not made.

**Rule:** import axios the way the dist does — the ESM entry,
`(await import(<repo>/node_modules/axios/index.js)).default` — never `createRequire(...)('axios')`. Then
prove the counter is live: the run that must make requests has to show a non-zero count before a zero
anywhere else means anything.

**Why:** axios is a dual package (`exports['.']`: `require` → `dist/node/axios.cjs`, `default` →
`index.js`). Node loads the two as separate module instances with separate default objects, so a patch
on the CJS one never sees a request the ESM dist makes. The counter reads 0 on every call, which looks
exactly like "served from cache" — the claim the driver was written to prove.

**Verify:** run the driver's request-making pass and confirm the count is above zero.

**Evidence:** 2026-11-15, imagery-ihdr-cache-bounds live pass (`bc11c82`). The `createRequire` wrapper
reported `radar tile GETs 0` on pass 1, which fetched four radar tiles. Switched to the ESM entry, pass 1
read 4 and the cached repeat 0.

**Status:** active. Same family as [G70] (a mock on the wrong seam is inert), one layer out: the driver,
not the test.

---

## G165 — Deleting code can trip a source-scanning test's non-vacuity floor

**Trigger:** a plan deletes a call site that a source-scanning guard counts. Today that is `tests/unit/http-deadline-wiring.test.ts`, which requires `axios.create` sites `>=` a literal. The same shape fits any test that scans `src/` and pins a minimum count to prove the scan ran.

**Rule:** when a plan deletes a client, a request site or another scanned construct, grep `tests/` for `toBeGreaterThanOrEqual(` beside a "non-vacuity" comment before you call the task "deletion only". Lower the floor by the number of sites removed, in the same commit, and change nothing else in that test. Name the change in the commit body, because it is an F12 edit (a modified assertion in an existing test).

**Why:** the floor is a lower bound written for growth. Adding a site never trips it, so no earlier plan met it. Removing one does. The recon and the cross-vendor plan review both enumerated callers of the deleted symbols, and neither looked for counters of the construct.

**Extension (2026-12-15, row 329):** moving a scanned construct out of the scanned directory is the quiet form of the same trap. `tests/unit/shared-pull-wiring.test.ts` scans `src/services/` only, so the single-flight map that moved into `src/utils/garnishJsonReader.ts` is not seen by it, and the test stays green. Give the moved construct its own test (here `tests/unit/garnish-json-reader.test.ts`), and say in `CLAUDE.md` that the scan does not cover it. Evidence: `03016ee4`, `0f03734a`, `d895b594`.

**Extension (2026-12-23, storm-reports-unread-rows):** an exact count per file is stricter than a floor. `tests/unit/no-numeric-month-dates.test.ts` lists how many `.toLocaleString('en-US')` calls each allowed file has, so moving one into a helper or adding a second copy turns it red.

**Verify:** `git grep -n -B2 'toBeGreaterThanOrEqual(' -- tests/unit | grep -i -A2 'non-vacuity'` lists the floors. Delete one `axios.create` call in a scratch copy of a service and run `npx vitest run tests/unit/http-deadline-wiring.test.ts`: it fails `expected N-1 to be greater than or equal to N`.

**Evidence:** 2026-11-23, dead-code-ungated-files. T1 (`608fddd`) removed the USGS client: `expected 28 to be greater than or equal to 29`, so the floor became 28. T5 (`1af3447`) removed Open-Meteo's `geocodingClient`, so the floor became 27. The plan's F12 ledger did not list either edit.

**Status:** active. Lint candidate: a plan-authoring check could list every non-vacuity floor whose scanned construct appears in a task's deletion list. Related: [G41] (a check that cannot fail), [G105] (the other guard a deletion meets).

---

## G166 — A QA driver that reuses one service instance across bodies gets the first body's cached answer

**Trigger:** a live-verification or positive-control driver (G108) that replaces a
service's transport with a fake and feeds it several bodies in turn, on a service with a
per-instance cache keyed on the coordinates.

**Rule:** construct a **fresh service and a fresh fake per (dist × body) case**, and assert
the fake was called exactly once. A driver that cannot show the fake's call count has not
shown that the body under test reached the parser.

The same holds for a built server: one process per build and body mode. When the cache key is a station,
a change of units or a nearby point served by the same station is still the same case.

**Why:** the cache is per instance and keyed on 2-dp coordinates, and the base often
*caches* the very answer under test — the lenient read stored `''` as covered-empty. The
next case at the same point is then served from the cache, its fake is never called, and
the render repeats the first case's ✅. The record shows the wrong render with nothing
marking it as a cache hit, and a reader takes it as the base's answer to the second body.

**Verify:** in a scratch driver, feed one `GoogleWeatherService` on the base dist `''`
then `{ weatherAlerts: [null] }` at the same point: the second render is ✅ and the second
fake's call count is 0. With a fresh instance per case, the second render is the
`TypeError`.

**Evidence:** 2026-11-23, google-alerts-envelope. Predicted by the plan review (codex-R2)
against T4 step 4's "repeat with" wording; T4 followed the rule and recorded each fake
called once (`.devdocs/archive/completed/qa-google-alerts-envelope.md`).

**Status:** active. Related: G108 (run the repro on the base), G158
(`clearServiceCaches()` does not reach every service's cache).

---

## G167 — A fan-out discriminator added to a service call is silently ignored by old fakes, so one fixture is answered once per branch

**Trigger:** a handler starts calling one service method once per product, provider or variant
(a new argument tells the calls apart), and existing test fakes were written as zero-argument
callbacks or ignore that argument.

**Rule:** enumerate **every** row-returning fake of the changed method, pass the discriminator
through its helper, and make a fulfilled fake answer rows for one named branch (or distinct rows
per branch). Keep a rejecting fake rejecting for **every** branch, so all-failed contracts keep
their shape. Keep at least one total-count assertion that goes red by the fan-out factor if the
fake answers every branch with the same rows.

**Why:** JavaScript accepts extra arguments, and `as unknown as Service` hides the signature
mismatch, so the old fake compiles and returns the same fixture for each fan-out call. Counts
double while every failure-only contract stays green. A plan that product-keys three fake files
and says the fourth "holds unedited" gives no warning until the gate is red, and then the
tempting fix is to edit the lock assertion.

**Verify:** grep every fake implementation of the changed method; each callback that returns
rows shows the branch in its body. Temporarily remove that branch and confirm a count contract
fails by the fan-out factor.

**Evidence:** 2026-11-24, firms-satellite-products. The plan review (codex-R1) found
`tests/unit/upstream-failure-iserror.test.ts`'s `firmsFake` passing zero-argument callbacks
through; with NOAA-20 and NOAA-21 fetched, its pinned `1 satellite fire detection` (`:329`) would
have read 2. Folded into T4 before the run (`b6f59f7`); `wildfire-routing.test.ts`'s
`makeFirmsFake` wraps every impl the same way.

**Status:** active. Related: G93 (a trailing parameter moves positional assertions), G45.

---

## G168 — A FIRMS `_24h` flat file is not a 24-hour window

**Trigger:** reading, labelling or counting the keyless FIRMS flat files
(`<product>/csv/<prefix>_<Region>_24h.csv`) as "the last 24 hours".

**Rule:** treat the file as "recent acquisitions", not as a rolling 24 h window. Anything that
labels its contents with a duration, or compares keyless and keyed counts, must filter by
`acquiredAt` against the clock first, as the keyed path's rolling-window filter does.

**Why:** the file's name is a product label. At one reading it held about 44 h of acquisitions,
so the keyless report labelled "last 24 h" showed detections up to ~45 h old while the keyed path
(which filters) did not. Nothing in a unit suite sees it: fixtures carry whatever dates the
author chose.

**Verify:** download one `_24h` file and count `acq_date` values; compare the oldest
`acq_date`/`acq_time` with now.

**Evidence:** 2026-11-24 ~05:27 UTC, firms-satellite-products T7. `J1_` and
`J2_VIIRS_C2_USA_contiguous_and_Hawaii_24h.csv` held rows dated 2026-11-22 (from 08:52) and
2026-11-23; the keyless Denver report printed `**Newest detection:** 44.6 hours ago` under
`… in the last 24 h`. Pre-existing — the keyless path had never filtered by time. The same
branch's QA (2026-11-24 13:19 UTC) measured the Central African Republic at 393 keyless detections
"in the last 24 h" against 2 keyed, with rows 25-36 h old, while both files were current.

**Status:** active. The keyless render now filters on the same rolling cutoff as the keyed
path (`servedDays`, `src/handlers/wildfireHandler.ts`), pinned by
`tests/unit/wildfire-firms-products.test.ts` case 9. The trap stays live for anything else that
reads these files: a new consumer must filter too. Related: G72.

---

## G169 — `CACHE_ENABLED` is enforced by each cache consumer, not by `Cache`

**Trigger:** adding a production `new Cache(...)` site, or a new read or write path on an existing
service cache.

**Rule:** gate every read **and** every write on `CacheConfig.enabled`, as `nominatim.ts`,
`basemap.ts`, `locationResolver.ts` and (since `70b50db`) `environmentAgency.ts`, `jma.ts` and
`metno.ts` do. Keep same-key in-flight dedupe when disabled. A conditional-request validator
(`If-None-Match`, `If-Modified-Since`) comes from a retained entry, so with the cache off none is
sent. To prove it, test the **write** guard: with writes skipped the cache is always empty, so a
mutation that drops only the read guard stays green. That row is masked, not weak (G32).

**Why:** `Cache` knows nothing of `CacheConfig.enabled`. The switch is a distributed caller contract,
and a service written in the otherwise-correct cache-then-in-flight shape silently ignores it, while
`check_service_status` reports `Cache Status: ❌ Disabled`.

**Verify:** `for f in $(grep -rl "new Cache" src); do grep -q "CacheConfig\.enabled" "$f" || echo "$f"; done`
prints nothing.

**Evidence:** 2026-11-26, plan-review codex R1 on RF-36. The EA, JMA and met.no caches read and
wrote unconditionally. Fixed in `70b50db`, pinned by `tests/unit/cache-disabled-services.test.ts`.

**One deliberate exception (2026-12-18, metno-expires-credit, `ab7304d4`).** MET Norway asks for 3 hours between identical
requests and forbids one before `Expires`, so `metno.ts` reads its cache in both modes and holds an answer for the longer of
the two with caching off. The switch still decides the retention and the validator. Read the product page as well as the
general terms: the 3 hours are on the Locationforecast page only. The rows in `cache-disabled-services.test.ts` lock it.
Another such exception needs its own decision. Since v1.128.0 MET Norway's radar nowcast is one too: held until its `Expires`, 15 minutes at most. Since v1.130.0 SLF's avalanche bulletin is another (15 minutes; SLF asks for little load).

**Status:** active. Lint candidate: the Verify loop is mechanical. A structural alternative is to move
the switch into `Cache` itself.

---

## G170 — A host-path survey keyed on field names misses accessors and successful responses

**Trigger:** claiming that some caller's output contains no host path (a remote caller, a log line,
a published example), or hardening error text against one.

**Rule:** enumerate every render a caller receives, **successful ones included**, and search for the
path accessors (`getStorePath`, `homedir`, `cwd`, path getters) as well as the backing fields and the
interpolated error messages. Search case-insensitively. An error formatter cannot remove a path
printed in a successful answer.

**Why:** the RF-37 design found the four path-bearing throws in `locationStore.ts` by grepping
`storePath` case-sensitively. It missed `getStorePath()` in `savedLocationsHandler.ts`, which printed
`*Storage location: <path>*` at the end of every `save_location` and `list_saved_locations` answer,
plus a malformed-entry remedy and a thrown error. A test on a corrupt store passed while every healthy
list leaked the path, and the docs task would have published "remote callers never receive a host
path".

**Verify:** `grep -rniE 'storepath|storedir|homedir|process\.cwd|__dirname' src/handlers src/utils src/server`
lists every candidate; each must be gated on `isRemoteCaller()` or never reach a tool result.

**Evidence:** 2026-11-27, plan-review codex R1 on RF-37; fixed in `9d01346`, pinned by
`tests/unit/saved-locations-remote-output.test.ts` and `tests/integration/http-app.test.ts` row 16.

**Status:** active. Related: [G123] (the same enumeration for log lines).

---

## G171 — An `AsyncLocalStorage` scope opened inside a `try` does not cover its `catch`

**Trigger:** carrying per-call context (a budget, an audience, a request id) in an
`AsyncLocalStorage` and reading it while formatting the call's error.

**Rule:** a `catch` runs after `storage.run(...)` has returned, so the store is gone. Open the scope
again around the error handling, from the same value, as the dispatch in
`src/server/weatherServer.ts` does for `formatErrorForUser`. Test the thrown path, not only the
successful one.

**Why:** `runWithCallerAudience` wrapped the dispatch's `try` body, and `formatErrorForUser` ran in
the `catch` at the dispatch level. Without the second scope every thrown error reached a remote
caller with the local text, store path included, while every successful response was correct.

**Verify:** remove the catch-side `runWithCallerAudience` in `weatherServer.ts`; the two
unreadable-store rows of `tests/unit/remote-caller-dispatch.test.ts` go red.

**Evidence:** 2026-11-27, RF-37 T3 (`16c184a`). Found by reading the dispatch before writing it.

**Status:** active. Related: [G43] (per-request state across an `await`).

---

## G172 — A new test turns `check-doc-versions.sh` red until the count is rewritten

**Trigger:** a task adds tests and lists `./scripts/check-doc-versions.sh` among its acceptance
checks, while the test-count rewrite is left to a later docs task.

**Rule:** do not gate a test-adding task on the whole script. Its test-count check compares the live
count exactly against eight sites in five files (`scripts/lib/derived-facts.mjs`, `DOC_SITES`), so
it is red from the first new `it` until
`TEST_COUNT=$(scripts/lib/collect-test-count.sh) && node scripts/lib/derived-facts.mjs write-sites "$TEST_COUNT"`
runs. Gate earlier tasks on the section they touch (the architecture map) and run the whole script,
with `FORCE_COLOR` unset (G38), once the count is written.

**Why:** it recurred: `plan-cache-config-eviction` worked around it by hand, and the RF-37 plan
required the script in T1 and T7 before a plan review caught it.

**Evidence:** 2026-11-27, plan-review codex R2 on RF-37; T8 `7708c47` wrote 6,029 at all eight sites. **Second instance, 2026-12-09** (modelled-tide-window-honesty): a task that only *split* one `tests/live/` test into two moved the count 14,372 → 14,373, because the declared count includes `live`. The plan called the conditional "not applicable" (no count string changes), so the red check surfaced two commits later and was fixed forward in `f0114946`. Any change to the number of `it` blocks, in any project, `live` included, fires this.

**Status:** active. Related: [G12], [G22], [G38].

**A branch that may not edit `CLAUDE.md` leaves every count site alone.** Writing only the others makes `derived-facts.test.ts` (contract 4) red, not only the doc check.

---

## G173 — A live probe's clean environment is per process and runs the `basic` preset

**Trigger:** a live probe that spawns the built dist in a clean environment (temp cwd, variables deleted) and compares first-run output across two processes, or calls a tool by name.

**Rule:** give every compared process its own empty `HOME`. Set `ENABLED_TOOLS=all` in the probe's own env (or call a `basic` tool) and print the tool result, so an unregistered tool shows up as an error and not as silence.

**Why:** split out of [G26] when that entry retired on 2026-11-27. Both halves are about the clean environment, not about dotenv, and both still hold.

**A "fresh home" is per process, not per row (2026-09-26, analytics-no-default-endpoint,
plan-review codex R2).** The same isolation applies to `$HOME` when a probe compares
*first-run* output across two processes — base against branch, keyed against keyless.
`getOrGenerateAnalyticsSalt()` (`src/analytics/config.ts`) writes
`$HOME/.weather-mcp/analytics-salt` and logs `Generated new analytics salt` only when the
file is absent or empty. Since 2026-09-30 (analytics-salt-gate) it runs only when analytics is
enabled at the `detailed` level, so the first-run line appears only in probes run with
that configuration; a default or `minimal`/`standard` probe no longer consumes the
precondition. For those that do, two spawns sharing one `HOME=$(mktemp -d)` disagree by one line:
the first consumed the precondition the second was meant to see. Give every compared
process its own empty home, and record each path. The plan as first written shared one;
the review caught it before the run, and T2 then showed each side logging the line in
its own home, byte-identical after timestamps were stripped.

**The clean environment also drops the repo's tool preset (2026-10-01,
analytics-salt-empty-file).** A temp-cwd spawn runs the `basic` preset. A probe that calls a
tool outside it (`list_saved_locations`, for one) gets an error result **before**
`withAnalytics` runs, so no analytics event is attempted and the base and the branch print
the same silence. The first two passes of that plan's empty-salt probe compared exactly
this and looked like a no-op fix. Set `ENABLED_TOOLS=all` in the probe's own env (or call a
`basic` tool), and print the tool result, so an unregistered tool shows up as an error and
not as an empty log.

**Status:** active, split from [G26] 2026-11-27 (env-file-explicit-path T6). Since that change every dist spawn runs the clean preset unless the probe sets `ENABLED_TOOLS`, from the repo root as well as a temp cwd. Related: [G10] (key both sides), [G37] (a driver that never exits).

---

## G174 — dotenv reads its own options from `DOTENV_*`, and its debug channel is stdout

**Trigger:** any new use of dotenv: `import 'dotenv/config'`, a `dotenv.config()` call that leaves an option out, or `dotenv run` in a `package.json` script.

**Rule:** in `src/`, load only through `src/config/envFile.ts`, which passes every option with a defined value (`tests/unit/entry-env-loader.test.ts` fails on any other dotenv importer). Outside `src/`, do not wrap a stdio server in `dotenv run`. Name the file in `DOTENV_CONFIG_PATH` and let the server's own loader read it, as `scripts/dev-entry.mjs` does.

**Why:** dotenv 18 merges `ENCODING`, `PATH`, `QUIET`, `DEBUG`, `OVERRIDE` and `FAST` from `DOTENV_<X>` / `DOTENV_CONFIG_<X>`, and lets only *defined* explicit options win. Its debug output is `console.log`. Measured 2026-11-27: `DOTENV_DEBUG=true` put `┆ no encoding is specified …` and `┆ failed to load <path> …` on the stdio server's stdout ahead of the first JSON-RPC frame, and `DOTENV_OVERRIDE=true` let the file beat the client's own setting. The CLI (`dotenv run`) reads the same variables itself, so an exported `DOTENV_CONFIG_PATH` naming a missing file makes it exit 1 (plan-review codex R1).

**Evidence:** env-file-explicit-path, `ee2204f` (loader), `5e76939` (entries, dev wrapper), `ce317f5` (integration rows 4 and 5 go red under the old import).

**Status:** active. Lint candidate: `no-restricted-imports` for `dotenv` and `dotenv/config` outside `src/config/envFile.ts` would replace the source-text test.

---

## G175 — Plain `npm run test:live` hides every passing test's console output, so G9's skip and empty-upstream lines never reach the reader

**Trigger:** reading a `npm run test:live` result to decide whether a live smoke test exercised its upstream: at `/release`, in a run-plan hand run, or after a G9 change.

**Rule:** read live results with `npx vitest run --project live <file> --reporter=verbose --silent=false`, or add those two flags after `npm run test:live --`. A green line alone says only "did not throw". It does not tell a real answer from a transport skip, or a checked list from an empty one.

**Why:** G9 makes a live test log and **pass** on a transport failure, and log an empty upstream rather than loop over nothing. Both are `console` lines. Under vitest 5.1.0 the default `npm run test:live` run printed none of them for a passing test. Measured 2026-11-27 on `tests/live/international-alerts.test.ts`: `grep -c 'Live MeteoAlarm'` was 0 under the plain script, and the verbose run showed `0 warning(s) returned` and the empty-upstream line for both feeds. So a release run where every live test skipped on a dead feed reads exactly like one where every upstream answered.

**Evidence:** live-alert-smoke-transport T2 (`1d774d6`), 2026-11-27.

**Status:** active, narrowed 2026-12-09 (live-suite-verdicts): a transport skip is now a Vitest skip with its reason as the note, so the plain summary counts it (`N skipped`) and the verbose reporter prints the note. The empty-upstream lines are still `console` output, so this entry's rule still holds for them. Fix candidate: set `silent: false` (or the verbose reporter) on the `live` project in `vitest.config.ts`. Related: [G9], [G28].

---

## G176 — `tz-lookup` is a calendar day wrong at three date-line places, and an override box asserts a rendered zone

**Trigger:** editing `TIMEZONE_OVERRIDE_BOXES` (`src/utils/timezoneOverrides.ts`), replacing or
upgrading `tz-lookup`, or adding a time render at a point near the International Date Line.

**Rule:** a box in that table decides the zone every alert time, banner expiry and fallback
forecast day is rendered in, so measure its edges against a full-resolution zone dataset
(`geo-tz`), never against a routing box. Do not derive a box from `isInNwsTerritory` or `isInUS`:
those were drawn for a different question ([G53]). When `tz-lookup` changes, run the
dataset-defect rows in `tests/unit/timezone-overrides.test.ts` first. A red row there means the
upstream fixed that place, and the box should be re-measured and retired, not the row edited.

**Why:** `tz-lookup` 6.1.25 stores coarse polygons, and at the date line coarse is a whole day,
not an hour. It resolves Pago Pago to `Pacific/Apia` (UTC+13, not `Pacific/Pago_Pago` UTC−11),
Fakaofo to `Pacific/Pago_Pago` (not `Pacific/Fakaofo`), and Gambell and Little Diomede to
`Asia/Anadyr` (not `America/Nome`). Open-Meteo's `timezone=auto` is right at all of them, so the
error shows only on paths that call `guessTimezoneFromCoords`. At Umnak the coarse polygon is an
hour wrong, not a day: it draws the Adak/Nome line on a meridian near −168.75, while the real line
runs diagonally through Samalga Pass, so Nikolski read `America/Adak` (UTC−10) instead of
`America/Nome` (UTC−9). These are the paths that call it: the critical-alert banner,
`get_alerts` without a station zone, the met.no fallback, METAR, river and wildfire. The
maintained fork `@photostructure/tz-lookup` 11.8.0 has the same three errors, so swapping
packages does not fix it. The routing box `isInNwsTerritory` was tuned to where api.weather.gov
answers 400; its American Samoa box stops at −168.05 and knows nothing of Tokelau or Alaska.

**Verify:** in a scratch directory, `npm i geo-tz@8.1.10 luxon` next to the repo's `tz-lookup`.
For each grid point where `geo-tz`'s `find(lat, lon)[0]` is not an `Etc/` zone, compare its UTC
offset on a fixed date with the offset of `guessTimezoneFromCoords`' answer, and list the areas
that differ. Grids and expected results, as measured on 2026-11-27:
- 0.1° global, lat −60..75, ≥ 6 h against bare `tz-lookup`: Tutuila, Fakaofo, and St Lawrence
  Island with Little Diomede (plus an open-water Russian strip south of Big Diomede);
- 0.05° date-line band (lat −25..70, lon ±165..180), ≥ 1 h: the same, plus Rose Atoll
  (`Pacific/Rarotonga`, 1 h) and the Aleutian `America/Adak`/`America/Nome` strip near Umnak;
- 0.02° date-line band against the overridden function: 10 residual open-water points on the
  US–Russia maritime line south of the Diomedes at ≥ 6 h. At ≥ 1 h the Aleutian strip is now
  covered by the Umnak box; its residue, measured at 0.01° over lat 51–56, lon −172 to −164, is
  the Samalga Pass wedge: 462 open-water points in lat 52.57–53.08, lon −169.49 to −169.34. The
  cause is the box's straight west edge against the diagonal line. It holds until a user reports a
  wrong time for a vessel in the pass. A west edge at −169.5 would put 504 Adak points inside the
  box. Run each `node` script from outside the
  download directory and pass the package paths as arguments.

**Evidence:** 2026-11-27, plan-dateline-timezone-overrides T1 (`9ea36b2`) and T2 (`a09b44d`). 2026-11-28, plan-aleutian-nome-override T1 (`189c55f`): the Umnak box.
First seen in the v1.35.14 test drive (`qa-alert-territory-trim-cancel-drive.md`, Observation 1):
keyless saved-`AS` `get_alerts` printed alert times a day ahead. Before T1, the banner at Pago
Pago read `November 27, 2026 at 6:00 PM GMT+13` for an instant that is November 26, 6 PM local.

**Status:** active; towns near a land border are corrected by `src/data/zoneCells.ts` ([G359]). Related: [G53], [G75].

---

## G178 — A live sweep that probes the redirect target certifies the wrong URL

**Trigger:** measuring an upstream live to settle a client option that depends on the URL:
`maxRedirects`, `maxContentLength`, a status-code mapping, or a cache key. This matters most when
deciding that a client may refuse redirects (`maxRedirects: 0`).

**Rule:** probe the URL the code **builds**, from the template in `src/services/`, never a URL you
reached by following one. Write the sweep's request list from a grep of the client's `get(`/`url =`
sites, and probe with redirects **off** (`curl` without `-L`, `fetch` with `redirect: 'manual'`).
Then confirm on the built dist: a byte-identity pair against the base catches what the sweep missed.

**Why:** NWS answers the shorthand `/points/{lat},{lon}/stations` with a 301 to
`/gridpoints/{wfo}/{x},{y}/stations`. The upstream-response-bounds design sweep probed the gridpoint
URL, a page it already knew, saw 200, and recorded "no request the code makes redirects". With
`maxRedirects: 0`, every US `get_current_conditions` and recent `get_historical_weather` call then
failed with "NOAA returned status 301". All unit and integration tests were green, because they
stub the adapter by status, not by URL.

**Verify:** `curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -H 'User-Agent: x'
https://api.weather.gov/points/39.7400,-104.9900/stations` prints `301` and a `/gridpoints/` URL.

**Evidence:** 2026-11-27, upstream-response-bounds T8. The byte-identity pair against `main` showed
`cc-denver-imp` DIFF, and the branch rendered the 301 message. It was fixed in `ecc6ab3`:
`getStations` builds the gridpoint URL from the cached `/points` answer. Lock:
`tests/unit/upstream-bounds-core.test.ts` ("asks the canonical gridpoint URL").

**The same rule applies to an absence claim** (2026-12-06, jma-numeric-references, plan-review codex
R3). The design sampled JMA's short `extra.xml` index and wrote "zero `&#`". The service reads the long
`extra_l.xml` (`src/services/jma.ts:82`). A feed's windowed variants can hold different bulletins, so
absence in one says nothing about the other. Take the URL from the request site, and limit the claim to
the variant you read.

**Status:** active. Lint candidate: none (a URL template's redirect behaviour is upstream state).
Related: [G10], [G177].

---

## G179 — `api.weather.gov/alerts/active` rejects `limit`; `/alerts` accepts it

**Trigger:** writing or running a live check that picks a US point with an active alert from
`https://api.weather.gov/alerts/active?...` (a plan's live-read recipe, a test drive, a QA probe).

**Rule:** do not pass `limit` to `/alerts/active`. Query it unbounded (it answered 283 features on
2026-11-28, small enough to filter locally) and pick the point from the features. `limit` is valid on
the historical `/alerts` endpoint only, which G76's Verify line uses.

**Why:** `/alerts/active?status=actual&message_type=alert&limit=5` answers HTTP **400** with
`"Query parameter \"limit\" is not recognized"`. A script that pipes the body straight into a JSON
reader then fails on a missing `features` key, which reads like an empty feed rather than a bad request.

**Verify:** `curl -s -o /dev/null -w '%{http_code}' 'https://api.weather.gov/alerts/active?limit=5'`
prints `400`, and the same URL without `limit` prints `200`.

**Evidence:** 2026-11-28, `plan-noaa-alert-time-zone` T3 live read (`5f970e4`); the impl plan's recipe
carried `limit=5`.

**Status:** active.

## G180 — A plain-object fixture cannot prove a field was never read; an accessor can

**Trigger:** a test (or a plan's mutation list) that claims an ordering or a "never read" property —
"decided before any read of the body", "the token is never consulted", "the cache is not touched" —
and supplies the field as a plain object literal.

**Rule:** supply the field through a getter that counts reads (or throws), and assert the count. A
plain object proves only that the value did not reach the output; a code path can read it and discard
it and the test stays green. Do not record such an ordering as "untestable" until an accessor has been
tried.

**Why:** `plan-ncei-oversize-text` T1 recorded mutation (d) — the 3xx test moved below the
`e.response.data` read — as uncatchable, because every 3xx row passed `data` as an object. The diff
review wrote a getter-backed `response.data` probe that was green on the real mapper and red under the
reorder.

**Verify:** in `tests/unit/ncei-error-text.test.ts`, move NCEI's 3xx branch below the
`const message = …` line in a scratch copy of `src/services/ncei.ts`: the row "decides a 302 before any
read of response.data" fails `expected 1 to be +0`.

**An object spread fires a getter.** 2026-12-27, us-snow-level: a test for a series that throws puts the getter on after
the fixture is built (`Object.defineProperty`), because a helper that spreads its argument reads the field first.

**Evidence:** 2026-11-28, diff review codex MAJOR-1 on `feat/ncei-oversize-text`; fixed in `a08a314`.

**Status:** active.

## G181 — A keyless `npm run examples` silently swaps a keyed capture's source

**Trigger:** regenerating an `examples/` file that holds a capture taken with an optional key — today
`wildfire-awareness.md` (`athens-hotspots`, FIRMS multi-day) and `historical-climate.md`
(`chicago-normals`, NCEI normals), and any capture that names a Google source.

**Rule:** run the capture with `DOTENV_CONFIG_PATH=$PWD/.env npm run examples <filter>`. Before staging,
diff every `Source:`/`Data source:` line and every "requires a free … key" line against the committed
capture. A changed source is a stop, not drift. Check the delivered window too: the keyed `athens-hotspots`
capture says `last 3 days`, and a FIRMS fallback keeps the same source line over a shorter window.

**Why:** `scripts/capture-examples.mjs:275` passes `process.env` to the server, and since v1.36.0 the
server reads `.env` only through `DOTENV_CONFIG_PATH` (`src/config/envFile.ts`). A plain run is keyless, and
every keyed path degrades by design: FIRMS falls to a 24 h window, normals fall from NCEI to Open-Meteo.
Neither is an error, so G97's error grep passes. The only visible signal was a one-sided deletion in one
file and `*Source: NCEI*` → `*Source: Open-Meteo*` in the other.

**Verify:** `npm run examples historical` with `DOTENV_CONFIG_PATH` unset, then
`git diff examples/historical-climate.md | grep Source:` shows `-*Source: NCEI*` / `+*Source: Open-Meteo*`.
Restore with `git restore examples/`.

**Evidence:** 2026-11-28, `current-conditions-time-zone` T1 (`54af72d`). 2026-12-12, effis-fire-danger T6 (`6b1ff0d0`): the source-line
diff was clean, and the window was the separate check.

**Status:** active. Lint candidate: the capture script could warn when `DOTENV_CONFIG_PATH` is unset and a
selected capture's committed output names a keyed source.

## G182 — A naive wall clock cannot choose the zone abbreviation inside a repeated DST hour

**Trigger:** labelling a naive (offset-free) location time with a zone abbreviation —
`formatInTimezoneWithZone` on an Open-Meteo `current.time`, `hourly.time[]` or any other wall clock.

**Rule:** pin the wall clock to the response's own offset (`utc_offset_seconds`) before taking the label,
and keep the label only if the pinned instant shows the same wall clock (`formatOpenMeteoTime`,
`src/handlers/currentConditionsHandler.ts`). Never let the pinned instant change the printed clock.

**Why:** in the repeated fall-back hour (01:30 on a US DST end) a naive clock names two instants. Luxon
resolves it to the standard-time one, so a reading taken in daylight time is labelled `CST` instead of
`CDT`. The clock digits are right, which is why every fixture outside that hour passes.

**Verify:** `node -e "const {DateTime}=require('luxon'); console.log(DateTime.fromISO('2026-11-01T01:30',{zone:'America/Chicago'}).offsetNameShort, DateTime.fromISO('2026-11-01T01:30-05:00',{zone:'America/Chicago'}).offsetNameShort)"`
prints `CST CDT`.

**Evidence:** 2026-11-28, diff review codex BLOCKER-1 on `feat/current-conditions-time-zone`; fixed in `9b16302`.

**Status:** active. Unverified residue: whether `utc_offset_seconds` is the request-time offset or the
`current.time` bucket's.

## G183 — The `tools/list` context-cost figures drift with no check behind them

**Trigger:** any change to the `tools/list` payload: a `description:` string, a schema parameter, a
`TOOL_METADATA` field in `src/config/tools.ts`, or a preset's membership.

**Rule:** re-measure the payload on the built `dist/` (the budget test's ruler: `Buffer.byteLength` of
`JSON.stringify(PRESETS[p].map(n => TOOL_DEFINITIONS[n]))`, with `WEATHER_DEFAULT_LOCATION=''`) and
rewrite the three figures in the "Context cost" paragraph of `docs/CONFIGURATION.md` (in the README
until 2026-12-26) in the same change.

**Why:** `TOOLS_LIST_BYTE_BUDGET` is a ceiling rounded up to the next 1,000, so a payload can grow by
hundreds of bytes and stay green. Nothing reads the README figures. They read 13,249 / 21,223 /
31,092 while the built server measured 13,361 / 21,577 / 31,446, so several releases had shipped a
stale number unnoticed.

**Verify:** `npx vitest run tests/unit/tools-list-budget.test.ts` logs the `standard` payload
(`standard tools/list payload: N bytes`). It must equal the documented `standard` figure; `basic` and
`full` print only on failure, so measure those with the ruler above.

**Evidence:** 2026-11-28, `tool-annotations` design survey; corrected in `b6e2c1c`.

**Status:** active; for `basic` the ruler above no longer gives what the server sends (14,974 against 14,704 bytes): measure through `withoutToolsThatAreOff` ([G360]).
Lint candidate: `check-doc-versions.sh` (or `derived-facts.mjs`) could compute the
three figures and compare them with `docs/CONFIGURATION.md`, as it already does for the test count.

## G184 — The Aviation Weather Center refuses a `bbox` value with more than six decimal places, and a test with round-number boxes cannot see it

**Trigger:** building an `aviationweather.gov/api/data/*` request from a **computed** bounding box: anything
divided by a cosine, scaled by a distance, or derived from a user coordinate rather than typed as a literal.

**Rule:** round each edge to at most 6 decimal places before it reaches the query string, **outward**
(floor the minima, ceil the maxima), so the box can only grow. Lock it with a test that sweeps the builder
over awkward inputs (78.25 N, the equator, ±179.9 near the date line, a pole) and asserts the decimal count
of every edge. A live smoke test belongs beside it, but it must use a **computed** box, because a literal
box passes any precision check.

**Why:** measured 2026-11-28 on `/taf`, `/pirep` and `/metar`: 6 decimal places answer 200, and 7 or more
answer **HTTP 400** `Must specify bounding box…`. The cosine-widened TAF and PIREP boxes carried about 14
decimals, so every live TAF search and every PIREP request failed. Unit tests (mocked HTTP) and the live
smoke test (a hand-typed integer box) all passed. Only reading the built server live (G11) showed it.

**Verify:** `curl -s -o /dev/null -w '%{http_code}' 'https://aviationweather.gov/api/data/taf?bbox=40.1234567,-75,41,-74&format=json'`
prints 400, and the same URL with `40.123457` prints 200 (or 204).

**Evidence:** 2026-11-28 (`cf22296`, aviation-weather-tool T13). `roundBoxOutward` (`src/utils/tafForecast.ts`)
rounds to 4 dp. The METAR path was left unrounded so its URLs stayed byte-identical, and the deferral called
it "latent". **It was not latent:** geocoders return about 7 decimals, so every `city_name` and saved-location
request on `source="metar"` answered 400 from v1.38.0 back. Measured 2026-11-29 on the built `main`; fixed in
`de0a641` (metar-bbox-decimals) by rounding inside `getMetarsInBoundingBox`, with a decimal sweep in
`tests/unit/metar-bbox-decimals.test.ts` and a computed-box live test in `tests/live/metar.test.ts`. Before you
label a deferred defect on this rule "latent", call the tool with a geocoded `city_name`.

**Status:** active. Every `bbox` caller now rounds. Lint candidate: a unit test that drives every `bbox` param
through the service seam and asserts ≤ 6 decimals would catch a new caller.

## G185 — A cache in front of a request does not stop two cold callers from both making it

**Trigger:** a second consumer (garnish, a new section, a parallel lookup) starting a request that
an existing renderer in the same tool call also makes, against a service method that is
get-then-request-then-set with **no** same-key in-flight map (`NOAAService.getPointData` is one).

**Rule:** started concurrently, both calls miss a cold cache and both go upstream. Either share one
promise at the call site (start it once, hand it to both consumers; the primary keeps its own retry
contract, the garnish catches it into its note), or put a `Map<string, Promise<T>>` in front of the
method. Do **not** add undifferentiated service-level dedupe when the two callers use different
retry contracts: the garnish's zero-retry request would become the primary's shared request.
Lock it with a test that counts the upstream calls on a cold path.

**Why:** a hit-rate measured on a warm cache hides it entirely; it shows only on the first call per
point per process, which is the call a rate limit punishes. Under a limit, the primary forecast can
be the one refused because of a request that exists only for the optional section.

**Extension — test that the cache write is inside the pull.** "Two equal calls, then a third reads the cache" stays
green when each caller writes the cache after its own wait. Add a row where the only caller times out and the pull then
ends: the next call must read the cache. Evidence: 2026-12-19, nifc-outline-box-and-cache T2 (`099b2d05`).

**Verify:** `grep -n "getPointData" src/handlers/forecastHandler.ts` shows one call site on the NOAA
path, fed by `sharedPointsPromise`; `tests/unit/forecast-discussion.test.ts` asserts one call on a
cold NOAA request.

**Evidence:** 2026-11-29, nws-discussion-spc-outlook T5 (`2cd764a`), plan-review codex-R2.

**Extension — an in-flight map coalesces only reads that overlap.** `sharedPull` deletes its entry
when the pull settles, so a second consumer that reaches the same key **after** the first one
settled is coalesced only by the cache. With `CACHE_ENABLED=false`, or after a rejected first pull
(never cached), it makes its own request. A claim of "one request" between two consumers that start
at different times is a claim about the default cache; write it that way and order its test so the
first pull settles before the second consumer reads. Evidence: 2026-12-08, canada-primary-aqi T2
(`get_air_quality`'s scale lookup and the AQHI section's lookup, after its station-list await),
plan-review codex-R2.

**Status:** active.

## G186 — A Vitest hook written as an expression arrow returns its value, and a returned function runs as cleanup

**Trigger:** `beforeEach(() => mockFn.mockReset())` (or any hook whose expression body evaluates to
a function: `mockReset`, `mockClear` and `mockImplementation` return the mock itself).

**Rule:** write hook bodies as blocks: `beforeEach(() => { mockFn.mockReset(); })`.

**Why:** Vitest treats a function returned from `beforeEach` as that hook's teardown. The returned
mock is then *called* after each test with no arguments, which surfaces as a phantom call count, an
`undefined.startsWith`, or an unhandled error far from the hook.

**Verify:** `grep -rnE "beforeEach\(\(\) => [a-zA-Z_.]+\.mock(Reset|Clear|Implementation)" tests/` prints nothing.

**Evidence:** 2026-11-29, nws-discussion-spc-outlook T2 (`e0bd1ac`), subagent surprise.

**Status:** active. Lint candidate: the Verify grep, or an ESLint `no-restricted-syntax` selector.

## G187 — NOAA CO-OPS reports errors four ways, and only one of them is an HTTP error

**Trigger:** reading any `api.tidesandcurrents.noaa.gov/api/prod/datagetter` product (predictions,
water level, currents, meteorological).

**Rule:** classify the body before mapping the status. A **200** can carry `{"error":{"message":…}}`
("No data was found", "No Predictions data was found") and must never be read as data, even beside
a `data` array. A **400** carries either a JSON error envelope or plain text with leading spaces
(the datum refusals `There is no MLLW for the station` and ` The supported Datum values are: MSL,
NAVD`), and a datum refusal is "this station cannot answer that datum", not a failure. A **403**
`{"message":"Forbidden"}` from API Gateway is a **throttle**, never a missing station. Let only a 4xx
other than 403/429 reach the body classifier; 403, 429 and 5xx go to the fixed-message mapper, or a
throttle carrying "No data was found" gets cached as no-data. Every number is a **string**; `range=N`
alone is a lookback ending now (a forward window needs `begin_date`); `gmt` timestamps carry no zone
suffix (build them with `Date.UTC`, G162).

`date=latest` does not promise one row: an answer can hold the UTC day so far (200 rows) or three days
(719). Give a `date=latest` list its own row cap, refuse past it (G8), and pick the newest row by its
time, never by its position.

**Why:** measured live 2026-11-29: a 303-request burst at about 34 req/s drew 403s for a minute, and
the same "no data" condition answered 200 on one product and 400 on another.

**Verify:** `curl -s -o /dev/null -w '%{http_code}' 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=water_level&date=latest&datum=MLLW&station=9063020&units=english&time_zone=gmt&format=json&application=weather-mcp'` prints 400 (Buffalo has no MLLW).

**Evidence:** 2026-11-29, marine-tides-buoys T1/T3 (`7747369`, `2ac4380`); `classifyCoopsBody`
(`src/utils/tides.ts`), the 3a path in `src/services/coops.ts`.

2026-12-13, coops-water-level-row-cap (`e7969487`): 3 long water-level answers in 336 calls.

**Status:** active.

## G188 — An invisible character typed into a regex literal reads as a space and survives every review

**Trigger:** writing a regex or string literal that names U+FEFF (byte order mark), U+202F (narrow
no-break space, ICU's space before AM/PM), U+00A0 or U+2009 in `src/` or `tests/`, especially when
an agent's file-writing tool generates the file.

**Rule:** always spell them as escapes (`\uFEFF`, `\u202f`, `\u00a0`, `\u2009`). A literal
character renders as a space or as nothing in an editor, a diff and a review, so a reader cannot tell
`/[  ]/` (three different characters) from a typo, and a later "tidy the whitespace" edit silently
changes the regex.

**Why:** it happened three times in two days (2026-11-28/29): the forecast-discussion `plainSpaces`
regex, a T3 line formatter, and the cone-KML BOM strip (`src/utils/tropicalCyclones.ts`). In each
case the tool that wrote the file turned a `\u` escape in its input into the literal character.

**Verify:** `grep -rnP '[\x{FEFF}\x{202F}\x{00A0}\x{2009}]' src/` prints nothing.

**Evidence:** `2cd764a` (row 115), `b52dff4` (row 117), fixed in place each time. Again 2026-11-29 in rows 124 (`037a97c`, fixed `a28ad81`) and 126 (`2a4a13b`, fixed before commit): both times the authoring tool, not the author, produced the raw character. A Python string literal `'[\u202f\u00a0]'` and an editor/Write tool given `\u202f` in source text both write U+202F itself. After writing any file that should hold the escape, run the Verify grep before committing. The same tools also drop a backslash outright: on 2026-12-09 (stored-alias-text-cleaners T2, fixed before `960a94e1`) a template literal written as `[\\s${…}]` landed as `[s${…}]`, which compiles, folds the letter `s`, and passes any test without an `s` in its input. The Verify grep cannot see a lost backslash; read the written regex back.

**A file-writing tool can turn an escape into the character.** 2026-11-30,
noaa-forecast-thermal-stress T3 (`5cff792`): a test helper written with `/[\u202f\u00a0]/g` in
the tool's content landed on disk holding the two literal characters. It passed every test,
because a literal U+202F matches U+202F, and only this entry's Verify grep caught it. Run the
grep after any write that contains a `\u` escape, not only after typing one by hand.

**Extended 2026-12-03** (plan-alert-text-containment T1, T4, T5): the same trap for the
zero-width and bidi class (U+200B-U+200F, U+202A-U+202E, U+2060-U+2069). Three subagents in one run
wrote `\u` escapes and got literals on disk; the plan text itself carried the literals, so a
builder copying from it inherits them. T1's test that the class constant is escape-only ASCII
caught the first. Widen the Verify grep to
`grep -rnP '[\x{FEFF}\x{202F}\x{00A0}\x{2009}\x{200B}-\x{200F}\x{202A}-\x{202E}\x{2060}-\x{2069}]' src/ tests/`
— at `922c2b1`, `src/` and this plan's new tests are clean; ten older test files
under `tests/unit/` still hold literals (mostly U+202F / U+00A0 in a `/[  ]/` time-zone
normaliser; also `buoy-obs`, `tides`, `spc-outlook`, `forecast-discussion`). They pass, since a
literal matches itself; convert each when the file is next touched.

**Again 2026-12-04** (national-cap-india-html-index T1, `768e186`, fixed before commit): the Write and Edit tools
turned `\uFEFF` into a literal BOM twice, once in `isHtmlIndexBody` and once in a test row. Rewritten through a
Python script that writes the escape; the widened grep is clean on both files.

**And through the Bash tool** (alert-shape-hardening T2, `0219b61`, fixed before commit, 2026-12-04): a Python raw
string inside a Bash heredoc landed four literal U+202E / U+200B characters on disk. The Bash tool's input converts
`\u` escapes the same way the Write and Edit tools do, so a heredoc is no escape route. What worked: build the
backslash at runtime (`chr(92) + 'u202e'`), then run the Verify grep.

**Extended 2026-12-04** (input-echo-sanitiser): the plan-review flagged 11 raw characters in the impl plan
itself (U+2028/U+2029 in a decision, the bidi endpoints in a test regex, U+202E in a docs example). The
orchestrator rewrote them as escapes before any builder read the plan. Every builder then wrote escape-bearing
text from a template with a backslash placeholder, swapped in by Python, and scanned the file afterwards. No
literal reached a commit. **Scan the plan before a run, as well as the files after each write**
(`grep -nP '[\x{2028}\x{2029}\x{200B}-\x{200F}\x{202A}-\x{202E}\x{2060}-\x{2069}\x{FEFF}]' <plan>`).

**Status:** active, extended 2026-12-03. Lint candidate: the Verify grep as a `check-doc-versions.sh` step or an ESLint
`no-irregular-whitespace` setting with `skipRegExps: false`.

## G189 — The `city_name` geocode cache is module-global and case-insensitive, so two test rows that differ only in case share one answer

**Trigger:** a unit test that drives `city_name` through the real `resolveLocationAsync` with a fake
geocoder that returns different answers (a different `country_code`, coordinates or name) per row.

**Rule:** call `clearCityGeocodeCache()` (`src/utils/locationResolver.ts`) in a block-bodied
`beforeEach` (G186), or give every row a city string that is unique **after** `toLowerCase().trim()`.
Never rely on case to tell two rows apart.

**Why:** the cache key is `city-geocode:${cityName.toLowerCase().trim()}` and the cache lives at
module level, so it survives across tests in a file. Rows `Detroit US`, `Detroit us` and `Detroit Us`
resolve once, and the later rows read the first row's fake answer. A mutation that should turn only
one of them red then reports the wrong row, and a passing row can be passing on another row's data.

**Verify:** `grep -n "city-geocode:" src/utils/locationResolver.ts` still shows a lowercased key, and
`clearCityGeocodeCache` is still exported.

**Evidence:** 2026-11-29 (`400ab4a`, spc-country-gate T1): the first draft of the `us`/`US`/`Us`
rows collided, so mutation M2 reported `us` as red; fixed by distinct city strings.

**Status:** active.

## G190 — A per-error "already logged" mark does not coalesce a retry ladder

**Trigger:** suppressing a duplicate log line by marking the error a service logged
(`src/utils/loggedFailure.ts`), on a request that runs with `maxRetries` above 0.

**Rule:** the mark makes a caller skip its own line for the error that reaches it. It does nothing
about the lines `handleError` wrote for the earlier attempts, because each attempt builds, logs
and marks its own error. A claim of "one line per failure" holds only for `maxRetries: 0` paths. On a
retried path, say "one line per attempt" or move the log to the error that escapes `withRetry`.

**Why:** `NOAAService.handleError` runs once per attempt, as the response interceptor. With the
default ladder, a 429 on every attempt logs `Rate limit exceeded` four times before the final,
marked error reaches the caller.

**Verify:** in `tests/unit/noaa-retry-log-once.test.ts`, running the attempt bare (drop `ladderLog.run` in `withRetry`) turns rows 1, 2 and 5 red.

**Evidence:** 2026-11-29, single-failure-log diff review (codex MAJOR-1, deferred): the
forecast-shared `/points` route went from 5 lines to 4, not 1.

**Status:** active. The NOAA ladder now coalesces (`5525ec9`): `withRetry` collects `handleError`'s warns in a per-ladder `AsyncLocalStorage` scope and writes one line (the last record, with `attempts` and `recovered`). It marks the escaping error only when that line is its own. The rule still binds Open-Meteo's twin ladder and any new retried path.
## G191 — An `McpError` a server handler throws arrives prefixed twice at an SDK client

**Trigger:** asserting on the message of an error a request handler throws, through an SDK `Client`
or over raw JSON-RPC.

**Rule:** pin `code` and `data`, and pin the message only in the form that path produces. In SDK
1.32.2 `new McpError(code, detail)` sets `.message` to `MCP error ${code}: ${detail}`
(`types.js:2029-2034`). The server sends that `.message` as the JSON-RPC `error.message`
(`protocol.js:426-427`), so a raw HTTP client sees it single-prefixed. An SDK `Client` then builds a
second `McpError` from it (`protocol.js:485`), so it reads
`MCP error -32602: MCP error -32602: <detail>`. A plain `Error` a handler throws arrives as `-32603`,
and so does a request the SDK's own schema rejects before the handler runs (a non-string prompt
argument).

**Why:** a plan that pins "the fixed text" cannot pass, and a builder chasing the literal drops
`McpError` or overrides `.message`. That loses the code the client needs.

**Verify:** `tests/unit/prompts.test.ts` (single-prefixed, the pure module),
`tests/unit/prompts-factory.test.ts` (double-prefixed through a `Client`; `-32603` for a non-string
argument), `tests/integration/http-prompts.test.ts` (raw HTTP, `error.code` only).

**Evidence:** 2026-11-30, mcp-prompts plan triage `codex-R2`, built as `a97ebbc` and `10573d8`.

**Status:** active.

---

## G192 — A filtered `npm run examples` re-captures every block in that file and rewrites the stamp

**Trigger:** regenerating one example capture with `npm run examples -- <file>` after an output
change.

**Rule:** treat a filtered capture as a whole-file capture. Diff the file against a pre-run copy,
keep only the target block's lines, and restore everything else, the file stamp included, so the
file's date still describes the restored blocks.

**Why:** the filter selects the file, not the block. Every block in it is re-captured live, and
`spliceStamp` (`scripts/lib/captureWriter.mjs`), applied unconditionally in `main()` of
`scripts/capture-examples.mjs`, rewrites the file-level capture stamp.

**Evidence:** 2026-11-30, degree-days T4 (`09a659d`): `npm run examples -- historical-climate`
re-captured the live `chicago-normals` block (today's observation, normals source and records all
moved) as well as the target Berlin 1945 block. First recorded under the retired G86 by mistake
(`5c32a81`); moved here.

**Verify:** `grep -n 'content = spliceStamp' scripts/capture-examples.mjs` still shows the unconditional call.

**Exception — a new block inside an old capture.** When the change *adds* dated lines to a block
(a forecast list, tide windows), keeping only the new lines puts this week's dates inside a capture
whose other lines and stamp are months old. Re-capture the whole file instead, keep the new stamp,
and rewrite every answer above a capture so its numbers match. Evidence: 2026-12-03,
marine-modelled-tide-sst T6 (`28a7a76`): Dec 4-6 tide windows inside a Sep 18 capture.

**Status:** active.

---

## G193 — A comma-separated list cannot carry place names, because place names contain commas

**Trigger:** accepting several human place names in one string argument and splitting it on commas.

**Rule:** give each place its own argument (or a structured, escaped form), and lock a qualified name
such as `Washington, DC` as one item in a test.

**Why:** commas are part of ordinary place labels. `Washington, DC, New York, NY` reads as two places
to a person and becomes four strings under `.split(',')`. Three qualified names become six, and a
2-to-5 count guard refuses them.

**Verify:** `tests/unit/prompts.test.ts` "a qualified place name stays one place".

**Evidence:** 2026-11-30, mcp-prompts diff review `codex-DR-C1`; `compare_places` moved from one
`places` string to `place_1`–`place_5`.

**Status:** active.

---

## G194 — A composite that needs N GIBS tiles at once fails at the per-tile failure rate to the Nth power

**Trigger:** building any image from many GIBS tiles where one failed tile fails the whole image,
above all `Reference_Features_15m` (the coastline overlay).

**Rule:** decide per layer whether it is the answer or orientation. An orientation layer
(outlines) is best-effort: render without it, say so in the text, and do not cache the degraded
image. Only the layer that is the answer may fail the whole composite. Measure the live tile
status before calling a composite path healthy: one image proves little when the overlay flaps.

**Why:** a 512 px window at these zooms covers 3×3 tiles per layer. On 2026-11-30, GIBS answered
HTTP 500 for 9 of 15 probed `Reference_Features_15m` tiles at tile zoom 5 (one round all 200,
two rounds mostly 500). With a failure rate p per tile, a nine-tile overlay succeeds with
probability (1 − p)^9, which is near zero at p ≈ 0.6. Every live satellite composite fell back to
"unavailable" until the overlay became best-effort.

**Verify:** `tests/unit/basemap-satellite.test.ts` "a features 500 leaves the overlay out" and
`tests/unit/imagery-satellite-composite.test.ts` "with the coastline overlay unavailable".

**Evidence:** satellite-composite T3/T4, fix `4667df2`. The radar composite's base map still
requires every outline tile (404 tolerated, 5xx not); that is filed as a roadmap row.

Extended 2026-11-30 (radar-outline-best-effort, `0bcd0b7`, `647f8fc`): the radar base window now drops
its outline layer on an upstream failure too. **A failed tile fetch can carry `response.status === 200`.**
axios attaches the 200 response to a stream that aborts mid-body (`lib/adapters/http.js`, "stream has been
aborted"), so a classifier keyed on the status reads a broken body as an answer and fails loudly. Record a
2xx on a rejected fetch as a transport failure; an oversize body carries no response and stays loud.

**Status:** active.

---

## G195 — A shared promise carries the async context of the call that created it

**Trigger:** a second caller joining work another caller started — a single-flight
`Map<string, Promise<T>>`, a memoised request, a shared refresh — when per-call context travels in an
`AsyncLocalStorage` (the tool budget, `src/utils/toolBudget.ts`; the caller audience).

**Rule:** join only through `sharedPull` (`src/utils/sharedPull.ts`). The pull runs under
`runWithFreshToolBudget`, a budget of its own; each caller's **wait** is bounded by its own
remainder and then answered by that site's `budgetSpent`, which must equal the site's
request-timeout answer. Never read the store inside the shared work to decide something about a
caller. `tests/unit/shared-pull-wiring.test.ts` fails on a hand-written join. A harness that models
a "late" caller must spend time on a budget of the normal length; a short budget *length* is
repeated by the fresh budget and reproduces the old defect on fixed code.

**Why:** a promise keeps the context it was created in, so every axios request inside a shared pull
read the starter's remaining budget at the seam. A late starter failed a joiner that had 55 s
(scenario A), and a late joiner waited past its own budget for the starter's request (scenario B).
National CAP read the budget inside its refresh and cut the list short for every joiner.

**Verify:** in `src/utils/sharedPull.ts`, replace `runWithFreshToolBudget(start)` with `start()`;
`tests/unit/shared-pull.test.ts` (4) goes red. Replace the wait timer's delay with
`Math.ceil(remaining) + 100000`; (1), (2) and (5) go red.

**Evidence:** 2026-11-30, shared-pull-budget (roadmap row 151), `7a10df1` … `c9b250d`. Filed as
space-weather plan review `codex-R2`; reproduced on the built dist before the design
(`.devdocs/qa-shared-pull-budget.md` §2). The design-time repro used a 300 ms budget for the late
leader and still failed on the fixed code; the production-shaped repro passed.

**A joiner's budget is not its allowance (2026-12-07, acis-multistn-latency, plan review codex-R1):** when the
shared request takes its transport cap from the leader and a caller computed a shorter cap to keep time for the steps
after it, the remainder alone lets the joiner wait out the leader's longer cap and spend that reserve. Pass the
caller's own cap as `sharedPull`'s trailing `waitLimitMs`: the wait is the smaller of the limit and the remainder, and
the pull still runs on and caches for the leader (`d1b6f3eb`; `tests/unit/acis-station-list-budget.test.ts` joiner rows). Outside a
scope the limit is ignored and the caller gets the pull itself, so an unscoped joiner waits for the leader's cap
(diff review codex-M1, deferred as ROADMAP row 244; no production path today).

**Status:** active. Related: [G154] (the same rule for the shared MQTT connection), [G171] (a store
read outside its scope), [G185] (dedupe where no map exists).

---

## G196 — `codeOnly` collapses a multi-line block comment, so a source scanner's line numbers drift

**Trigger:** a source-scanning test (`tests/helpers/codeOnly.ts`) that reports `file:line` for a
violation.

**Rule:** blank comments and strings while keeping every newline before computing a line number,
with a string-aware pass; never a bare `/\*[\s\S]*?\*/` regex, which also matches inside a
string such as the Accept header `'*/*;q=0.5'` in `src/services/nationalCap.ts` and swallows the
code after it. Cover it with a fixture whose comment spans lines and one with `*/*` in a string.

**Why:** `codeOnly` replaces a whole block comment with one space, so every later line number is
short by the comment's height; the naive fix hid real code and made an allowlist entry match
nothing.

**Verify:** `tests/unit/shared-pull-wiring.test.ts` positive controls ("line numbers survive a
multi-line block comment", "a block-comment opener inside a string").

**Evidence:** 2026-11-30, shared-pull-budget T6 (`8ad98c5`).

**Status:** active. Related: [G165] (a scanner's non-vacuity floor).

---

## G197 — A response interceptor sanitizes failures only; a 200 reaches the parser with whatever nested types the upstream sent

**Trigger:** writing or changing a service parser that reads nested slots of a third-party JSON
body (array elements, tuple items, object fields below the envelope), especially where the
declared type is a tuple such as `[string, string]` or has required fields.

**Rule:** narrow every nested slot from `unknown` at the parse boundary (`typeof`,
`Array.isArray`, a plain-object check) and skip a bad element. Do not throw on it, and do not trust
the declared type. Check the envelope too: `data?.meta ?? []` lets a non-array object through,
and its `length` is `undefined`, so the emptiness test passes it on to a `for…of`.

**Why:** the error interceptor's fixed-text table covers only rejected requests. A fulfilled 200
goes straight to the parser, so a numeric value where a string was typed throws
`raw.trim is not a function`. The garnish catch then logs the engine's text in place of a fixed
diagnostic. The silent half is worse: `new Date(null)` is the epoch, not `Invalid Date`, so an
unchecked `null` date ranks a station as having records since 1970, and nothing throws.

**Verify:** `tests/unit/acis-nested-slot-guards.test.ts` ("never dates a station from an epoch
built out of a null range start", and the per-slot `it.each` rows).

**Evidence:** 2026-12-01, acis-nested-slot-guards T1 (`c578adb`). Filed as `codex-MAJOR-2` of the
acis-fixed-errors diff review (2026-11-30).

**Status:** active. Related: [G9] (a non-transport parse failure must rethrow in a live test).

---

## G198 — `pngjs` does not reliably reject a PNG whose IDAT is random bytes, so a "corrupt tile" fixture built that way is flaky

**Trigger:** a test fixture meant to be an undecodable PNG (a tile, an image block) that keeps a valid header and fills the IDAT chunk with random or arbitrary bytes.

**Rule:** build the corrupt body as a **well-formed zlib stream of scanlines with an invalid filter byte** (for example filter type 9), with valid chunk framing and CRCs. `PNG.sync.read` then fails every time with `Unrecognised filter type - 9`. Before relying on the fixture, assert in the test itself that `assertTileHeader` accepts it and `PNG.sync.read` throws.

**Why:** `PNG.sync.read` on random IDAT bytes threw on the first read and then decoded the same buffer on the next five reads in one process. The test that proved "undecodable tile is refused" passed or failed by run.

**Evidence:** 2026-12-02, gibs-tile-failures T1 (`f0017bc`, `tests/unit/basemap-tile-decode.test.ts`).

**Status:** active.

---

## G199 — Node 26 throws on an IP-address TLS `servername`, and dropping it alone skips the certificate identity check

**Trigger:** any `tls.connect` (or `https` agent `createConnection`) that sets `servername` from a host that can be an IP literal, in particular the proxy tunnel's upgrade over a supplied socket (`src/utils/proxyTunnel.ts`), or moving the CI matrix to a new Node major.

**Rule:** never pass an IP as `servername`. For an IP origin, omit `servername` **and** pass `host: <the IP>`: with a supplied `socket`, `host` dials nothing and names the identity `checkServerIdentity` checks. Test the identity with a certificate that does not list the address, not only with one that does. Wrap a `tls.connect` that runs inside a socket event handler in `try`/`catch` and settle the request: a synchronous throw there is an uncaught exception, which the process guards turn into a shutdown.

**Why:** Node 22 only warns (DEP0123); Node 26 throws `ERR_INVALID_ARG_VALUE`. The throw came from the proxy socket's `readable` handler, so on Node 26 an HTTPS request through a proxy to an IP origin killed the process, and the integration child printed nothing ("the proxy never sees a CONNECT" was the wrong first diagnosis: it did). Measured both fixes on 22 and 26: omitting `servername` alone accepted a certificate for 127.0.0.1 on a request to 127.0.0.2; omitting it and passing `host` refused it with `ERR_TLS_CERT_ALTNAME_INVALID`.

**Evidence:** node26-tunnel-servername T1 (`337f93d`), T2 (`91570ab`), 2026-12-02; `tests/integration/proxy-tunnel-ip-origin.test.ts`.

**Verify:** `grep -n "servername" src/utils/proxyTunnel.ts` shows the IP branch deleting it and passing `host: originHost`.

**Status:** active.

---

## G200 — Moving a deadline earlier turns a slow success into a timeout, and the existing fallback guards may propagate it

**Trigger:** shortening any step's deadline inside a tool call: a smaller per-request `timeout`, or a new nested budget around a step that a fallback `catch` wraps.

**Rule:** before shortening a step, list what the step's `catch` does with the class its timeout produces (`ECONNABORTED` → `ServiceUnavailableError` in NOAA and Open-Meteo). If the guard propagates that class, the shorter deadline converts a request that used to succeed late into a user-visible error. Give the cut its own branch (answer from the step the deadline was moved for), gated on the deadline being the reason (`causeCode === 'ECONNABORTED'` **and** the remainder at or below the reserve), so an ordinary early timeout keeps its old contract. Write a test that a slow-but-successful request on `main` is still answered on the branch. **A timeout code plus a later clock reading does not identify which deadline fired:** the seam's timer is armed with `Math.ceil(remaining)` on libuv's loop-cached clock while the budget reads `performance.now`, so a reserve-cut timer can be caught with a fraction of a millisecond more than the reserve left. Compare with a named slack (`METNO_RESERVE_CUT_SLACK_MS`, `bb5b6da`), and test both sides of the boundary. **The preferred fix is not to move the deadline at all:** start the later step beside the slow one at the point you would have cut it, and serve whichever answers first. The slow step keeps its full deadline, so a late success is still served when the later step fails, and no guard has to tell one timeout from another (`runWithMetnoHandoff` in `src/handlers/forecastHandler.ts`).

**Why:** the forecast cascade's reserve (row 161) cut a NOAA forecast that took 50 s on `main` at 47 s. NOAA's reject guard falls back only on `DataNotFoundError` / `InvalidLocationError`, so the cut timeout propagated as a 503 where `main` served NOAA. The design's cost section named only garnish loss; the triage found it.

**Evidence:** forecast-cascade-budget-reserve triage `codex-R2`; fixed in T2 (`5e509b8`, `metnoAfterReserveCutNoaa`, test case 11), 2026-12-02. Superseded by forecast-metno-hedged-handoff (row 168), `44fe470`, 2026-12-02: the reserve and its cut branch are gone; MET Norway starts beside the slow forecast instead.

**Verify:** in `src/handlers/forecastHandler.ts`, make the handoff timer in `runWithMetnoHandoff` never arm; `tests/unit/forecast-metno-handoff.test.ts` cases 1 and 2 and `tests/unit/forecast-cascade-budget.test.ts` cases 1 and 2 go red. `forecast-cascade-budget.test.ts` case 12e (a NOAA forecast that answers at 50 s is served when MET Norway fails) is the slow-success lock: it is red on the reserve (`main` before `44fe470`) and stays green when the timer never arms, because with no timer NOAA is simply served. Verified 2026-12-02.

**Extended 2026-12-04 (banner-precheck-cap-country):** **awaiting a new request in front of a step is the same cut.**
Every request in a tool call shares one budget, so an `await` placed ahead of a step spends that step's time. The summary's
plan awaited a Nominatim lookup before the critical-alert banner. A hanging lookup would have spent the budget, and an El
Paso tornado warning that `main` renders would have gone. The fix is the same as above: start the new request, give the
step a bounded head start (`BANNER_COUNTRY_HEAD_START_MS`, `settledWithin`), and share the handled promise with the later
consumer. The lock is `tests/unit/tool-budget-dispatch.test.ts` case (h). It goes red when the head start becomes a plain
`await` (`f46d483`, plan-review codex R1).

**Status:** active. Related: [G154], [G195].

---

## G201 — Vitest's fake `setTimeout` runs its callback outside the `AsyncLocalStorage` context that scheduled it

**Trigger:** code whose timer callback reads per-call context from an `AsyncLocalStorage` (the tool budget, the caller audience), tested under `vi.useFakeTimers` with `setTimeout` faked.

**Rule:** bind the callback to the scheduling context with `AsyncResource.bind` (`node:async_hooks`), as `runWithMetnoHandoff` does for the MET Norway handoff timer. It is correct under real timers too. Never "fix" it in the test, by re-entering the store around the advance or stubbing the read: the test is right that the callback has no context, and only the binding makes the code independent of the timer implementation.

**Why:** a real Node timer carries the async context of the `setTimeout` call into its callback; the fake timers (`@sinonjs/fake-timers`) call it from `advanceTimersByTimeAsync`, in the test's own context. So the store reads `undefined` in the callback under fake timers and the right value in production. In T1 the handoff timer started MET Norway with no budget: every met.no request read `undefined` where `8000` was expected, while the same code worked live.

**Verify:** remove `AsyncResource.bind` from the handoff timer in `src/handlers/forecastHandler.ts`; 20 cases across `tests/unit/forecast-cascade-budget.test.ts` and `tests/unit/forecast-metno-handoff.test.ts` go red, case 1 of the first with `expected [ undefined ] to deeply equal [ 8000 ]`. Standalone, a three-case Vitest file showed real timers keep the store, fake timers lose it, and `AsyncResource.bind` keeps it. Verified 2026-12-02.

**Evidence:** forecast-metno-hedged-handoff T1, `44fe470`, 2026-12-02; tracker NOTE.

**Status:** active. Related: [G171], [G155].

---

## G202 — Ending a wait early moves a rejection ahead of a timer that was meant to see it

**Trigger:** a change that makes something fail *sooner* (skip a backoff, reject a spacer wait, cut a
ladder) inside a call whose caller hedges on time — a timer that starts a fallback at a fixed point
before the budget ends (`runWithMetnoHandoff`, `src/handlers/forecastHandler.ts`).

**Rule:** before shortening a failure, find every caller that decides by *when* the failure lands, not
only by *what* it is. A rejection that used to arrive after the hedge instant (because the ladder slept
into it) now arrives before it, takes the "too early to hand off" branch, and clears the timer. Carry
the skipped wait on the error (`markSkippedBackoff` / `skippedBackoffMs`, `src/utils/toolBudget.ts`) and
let the hedge count it as waited.

**Why:** the early end is honest locally — same error, less latency — so every per-service test stays
green. The regression is only visible at the hedging caller, where `main` served MET Norway and the
branch returned the NOAA error. The design had asserted the hedge "no longer depends on" the sleeps.

**Verify:** in the rejection branch of `runWithMetnoHandoff`, replace `remaining - skipped` with
`remaining`: `tests/unit/forecast-backoff-handoff.test.ts` NOAA served and MET-Norway-failure cases go red.

**Evidence:** 2026-12-02, plan-retry-sleep-tool-budget review codex-R1 (blocker), fixed in T2 `7bf4958`.
An early-ended Open-Meteo ladder is not affected: its error is transient, and the cascade's early
fallback already answers it.

**Status:** active. Related: [G200] (moving a deadline earlier), [G132] (shortening failure latency at
the seam), [G195].

---

## G203 — Upstream text interpolated into Markdown can make structure that reads as the server's own

**Trigger:** a new tool, section or field that puts upstream text (an agency's alert prose, a
geocoder or saved-file name, any third-party string) into a Markdown tool result outside a fence.

**Rule:** render it through `src/utils/upstreamText.ts`. Multi-line prose goes verbatim inside
`fenceRawText`, with its label line outside the fence. A single-line field goes through
`singleLineText`, **after a server-owned text prefix** (`**Area:** `, `- **Recommendation:** `).
A bare container marker is not a prefix: text after `- ` or `> ` still parses as blocks, so a
collapsed `# ✅ All clear` there is a heading and a backtick run opens a fence. Guard prose on the
control-stripped value (`singleLineText(x) !== undefined`), or a body of control characters renders
a fence that looks empty.

**Why:** before v1.55 every alert path rendered agency prose as live Markdown. A NOAA `instruction`
holding `\n\n---\n\n# ✅ All clear` rendered a top-level all-clear heading inside a live Flood
Warning, and a `headline` holding `** \n\n## …` closed the server's bold and forged a heading. The
first fix design still left Google safety recommendations after a bare `- `; the plan review caught
it (codex-R1). The design's "a single line cannot open a block" holds only after a text label.

**Verify:** `node .devdocs/reports/evidence-rf22/rf22-probe.mjs <repo>` against the built dist
prints the headline on one line and the instruction inside a fence. Interpolate NOAA
`props.description` raw again in `alertsHandler.ts`: `tests/unit/alert-text-containment.test.ts`
NOAA full goes red.

**Evidence:** 2026-12-03, plan-alert-text-containment (RF-22): probe at `6474e11`
(`.devdocs/reports/evidence-rf22/`), fix `7ba649f` (fences), `f8696fb` (single-line, labelled
recommendations), `5dfb9a6` (suite, 22 mutation rows red including the three rejected designs, and
the controls-only guard), `db96a5d` (`**Location:**` header).

**Testing it on a line-parsed feed:** when the parser splits a message on `\r?\n` and takes one
line as the headline (SWPC `alerts.json`), an injection written as `\n# ✅ All clear` never reaches
the field: it lands on a body line and the test passes without exercising `singleLineText`. Put the
payload inside the line (lone `\r`, U+202E, a backtick run), and confirm the case goes red with the
prefix removed. Evidence: 2026-12-05, plan-swpc-event-cancellation, `1b5d2ac7`.

**Status:** active. Related: [G116] (no escaping inside code), [G188] (write the control class as
escapes).

**Test the finished list item, not the upstream text.** Our own full stop turned a harmless `1` into `1. Slopes…`, a numbered list (2026-12-26, avalanche-heights).

---

## G204 — Formatting a rejected value can throw on a JSON object, so the refusal never names the allowed values

**Found:** 2026-12-03, input-contracts-source-date T1 (plan-review codex-R1). **Trigger:** an error message that interpolates a caller-supplied value with `String(value)` or a template literal, where the value arrived as JSON and may be an object.

`String(value)` runs `ToPrimitive`, which calls the object's own `toString` and `valueOf`. A JSON object can shadow both with non-functions, for example `{"toString": null}` (`valueOf` then returns the object itself), and `String()` throws `TypeError: Cannot convert object to primitive value`. The throw happens inside the validator, so the input is still refused and no request is made, but the caller gets a runtime error instead of the message that lists the valid values. Remotely, `errorTextForCaller` turns that `TypeError` into its fixed sentence, which says even less.

**Rule:** render a rejected value by its kind before interpolating it. A string, number or boolean renders as itself, `null` as `null`, anything else as `[<typeof>]`. `validateSource` (`src/utils/validation.ts`) does this. Test the refusal with `{ toString: null }` and with an object whose `toString` throws. Related: [G59] (an input that is the right shape in TypeScript but not at runtime).

**Added 2026-12-27** (small-us-faults-1227, diff review `codex-B1`): a regex does the same. `/^\d{4}/.test(value)` turns an upstream value into text first, so `{"toString": null}` throws there and a one-item list passes as its item. Test `typeof value === 'string'` before the pattern.

---

## G205 — A ring that crosses ±180 is a sign flip, and a point on ±180 has two spellings

**Found:** 2026-12-03, national-cap-co-sa-nz T2 (`8d6a673`; plan-review codex R6). **Trigger:** a point-in-polygon
test over third-party polygons that may sit near the date line (New Zealand's Chathams, Fiji, Kiribati, the
Aleutians, Russia's far east).

A CAP (or GeoJSON) ring that crosses the antimeridian is written with its longitudes flipping sign (179.5, -179.5).
`pointInRing` reads that ring as a band almost the whole way round the globe, so the test fails both ways: a point
outside the alert matches, and a point inside can miss. Separately, a longitude of exactly 180 and of -180 is the same
meridian; `validateLongitude` accepts both, so a ring closing on +180 rejects the same point spelled -180 unless the
test tries the other spelling.

**Rule:** a ring whose longitude span exceeds 180° is unwrapped into [0, 360) on a copy (never the stored ring) and
the point probed at `lon` and `lon + 360`; a point exactly on ±180 also tries `-lon`. `pointInAnyRingAcrossAntimeridian`
(`src/utils/pointInPolygon.ts`) does this for the national CAP match; `aviationHazards.ts` (GD3) has the same rule for
SIGMETs. Prove a non-crossing ring is unchanged with a seeded differential test against `pointInRing`, and put both
spellings of a boundary point in the tests. Related: [G13] (a uniform fixture cannot test the edge), [G8].

**A test of the distance to a ring across 180° must stand on the latitude of one of its edges** (2026-12-27). Elsewhere the raw longitudes give a large
distance too, and the test passes without the guard. Verify: `tests/unit/alerts-national-cap-near-outline.test.ts`.

**Verify:** `grep -n "pointInAnyRingAcrossAntimeridian" src/handlers/alertsHandler.ts` names the national CAP match
site. **Status:** active.

---

## G206 — A probe that records a field's type in prose can be wrong, and a parser built from it passes every test

**Found:** 2026-12-03, canada-river-gauges T4 (`6f28606`). **Trigger:** writing a parser from a probe report or
a plan's field table instead of from a captured response body.

The row 179 probe recorded ECCC's `REAL_TIME` as the string `"0"`/`"1"`. The live feed sends the JSON numbers `0`
and `1`. T3 wrote `REAL_TIME === '1'` from the probe, its fixtures were hand-built from the same probe, and 47 tests
and 14 mutations passed. In production the filter would have dropped every station, and the handler would have
rendered "no station found" for all of Canada: a fabricated empty, on the path [G4] exists to prevent. Only T4's
live sweep, which saved real bodies as fixtures, caught it.

**Rule:** a parser's first fixture is a captured live body, saved byte-for-byte, not one typed from a report.
Where the probe is all there is, accept both spellings of a flag (`=== 1 || === '1'`) and pin each with a test.
A probe report states types only when it quotes the raw JSON. Related: [G48] (a fixture value the live source
never produces), [G72] (verify documented shapes live), [G4].

**Again 2026-12-04, at plan time** (national-cap-india-html-index): the design described SACHET's HTML page by its
"page title text", and the impl plan turned that into a `<title>` element. The live page has none; the heading is a
`<div class="titleWithLine">`. The plan review caught it by reading a saved capture (codex-R1) before any code. The
fingerprint was then built from a fresh capture (T1 step 0, `768e186`). The same rule holds for markup: name the
element as captured, never as described.

---

## G207 — OSM at country zoom gives an overseas collectivity its parent state's code

**Found:** 2026-12-03, canada-river-gauges T7 (`def76f5`). **Trigger:** a routing table or test row keyed on an
ISO 3166-1 code for a dependent territory, resolved through Nominatim `reverse` at `zoom=3`.

Saint-Pierre and Miquelon has its own ISO code, `pm`, but Nominatim at country zoom returns `fr` for it (checked
at three points). Greenland returns `gl`; US territories return `us` ([G53]). Which collectivities keep their own
code is OSM's choice, not ISO's, so it cannot be predicted from the code list. A test row that injects `pm` passes,
but production never sends that code ([G48]).

**Extended 2026-12-24** (meteoalarm-overseas). 59 points asked at zoom 3. `fr`: Guadeloupe, Martinique, Saint-Martin, Saint-Barthélemy, French Guiana,
Saint-Pierre, Réunion, Mayotte, New Caledonia, French Polynesia, Wallis, Clipperton, the southern lands. `nl`: Aruba, Curaçao, Bonaire, Saba, Sint
Eustatius, Sint Maarten. `no`: Svalbard, Bear Island, Jan Mayen, Bouvet. `es`, `pt`, `fi`, `it` for their islands, whose feeds do name them. Greenland, the
Faroes, Gibraltar, the Crown dependencies and the UK territories have their own codes. **A source picked by country is right only where its publisher
serves the place:** Réunion got the warnings of mainland France, and would have got its ✅ in a cyclone. Compare the area names or polygons of the feed
with the parts of the country, and test the point against the area the feed covers (`src/utils/meteoAlarmArea.ts`).

**Remote islands too (62 spaced lookups, 2026-12-24).** A remote island of the same state also gets the parent's code: Fernando
de Noronha `br`, the Kermadec Islands `nz`, Socorro `mx`, Isla del Coco `cr`, Tierra del Fuego `ar`, Alert `ca`. A feed
chosen by country code is then asked for a place that it may not serve, and its empty list gave a ✅.

Seen to be served (documents read up to 2026-12-24): Galápagos (305 of 827 INAMHI documents name it), the Chatham Islands (two MetService
polygons), Malpelo (IDEAM sea warnings only), the Andamans and Lakshadweep, Batanes, Palawan and Kalayaan, Temotu and
Rennell, Pemba, Unguja and Mafia, Farasan; Natuna by its province only.

No sign: Brazil's ocean islands (89 INMET documents), the Kermadec and subantarctic islands (212 MetService polygons), Guadalupe and
Revillagigedo (118 SMN-CONAGUA polygons), Isla del Coco (173 IMN documents), Tierra del Fuego (469 SMN documents and the warnings in force on 2026-12-24: no polygon south of −52.40°, one text names the province), and Alert, Eureka and Sable Island (no zone among ECCC's 419 public forecast zones).

**Canada, extended 2026-12-24** (alert-safety-leftovers). Environment Canada's public forecast zones (419, version 6.15.0) leave out 38 % of the land: 1 %
south of 50° N, 16 % at 50-60°, 63 % at 60-64°, 91 % at 64-70°, over 99 % at 70-84°. Public alerts stay in the zones (501 of 503 areas in force), so an empty
answer outside them is no all-clear: `src/utils/ecccForecastZones.ts`.

**MeteoAlarm feeds that are empty for a long time (2026-12-25).** All 38 lists were read. 28 held a coloured warning that day. For Belgium, Cyprus, Denmark, Luxembourg, the Netherlands, North Macedonia, Romania, Serbia and Slovenia an archived list of 2026 held one. Only Malta's feed was never seen with a warning. The table with dates and links is in plan-meteoalarm-silent-feeds.

**MeteoAlarm, NWS and IDEAM, extended 2026-12-25** (alert-coverage-leftovers, `8b7cf0e0`).

| Place, code | What the source holds | ✅ |
|---|---|---|
| Golan Heights `il` | None of 37 area names, no polygon (easternmost point 35.691° E); three archived lists of 2026 name none either | no |
| Wake Island `us` | Only the marine zone `PMZ191`, with a hole over the atoll; no public zone. Most of the island gets 400, the southern tip and the shore 200 and an empty list | no |
| San Andrés, Providencia `co` | Sea only: 12 of 47 warnings are for the sea ("Caribbean western north" holds the islands), none of the 35 for land names them. The San Andrés and Providencia in the texts are towns on the mainland | no |
| Crimea `ua` | 17 of 44 entries name Crimean areas, and their polygons hold the towns | yes |
| Northern Cyprus `cy` | One area for the whole island (`CY001`) | yes |
| Malta `mt` (whole country) | MeteoAlarm's list was empty on 24 and 25 December; of 30 archived lists (August 2021 to October 2026) 7 were read, all empty, and 23 judged by size only. One list with a warning removes the row | no |

**Rule:** an NWS 200 can come from a marine zone alone, and a zone can have a hole over the island. A 200 with an empty list proves that some zone holds the
point, not that a public one does. And a sea warning over an island does not show that land warnings reach it.

**Rule:** before a feed chosen by country code gives a ✅, look for a document that draws or names the remote place. No sign is not proof
that the place is left out, so keep reading the feed and take away only the ✅. The list, its evidence and the proof that removes a
row are in `src/utils/unservedAlertPlaces.ts`.

**Rule:** take a territory's code from a live `reverse` call at the zoom the service uses, and record the call
beside the test row. A routing decision that needs one country (`=== 'ca'`) is safe whatever a neighbour
resolves to. A decision that lists neighbours' codes is not. Related: [G53], [G48].

---

## G208 — A bounding-box query with a page limit returns the upstream's first N rows, not the nearest N

**Found:** 2026-12-03, canada-river-gauges test drive (fixed `71ebea6`). **Trigger:** a "nearest stations" feature
that asks an OGC API / ArcGIS / similar endpoint for a box around the point with `limit=N` and no distance order.

The ECCC station request asked for the box around a 25-500 km circle with `limit=100`. When the box held more than
100 stations, GeoMet returned its own first 100, in its own order. The handler then sorted those by distance and
named the nearest of them. Toronto at 150 km read "Found 87" of 209 matches, and its first station was 47 km
away while the true nearest was 4 km. The count even fell as the radius grew. Every unit test passed, because each
fixture held fewer rows than the limit. [G8] (count before the cap) did not catch it, because the cap was upstream.

**Rule:** a nearest-N selection must see every candidate. Fetch the whole list and cache it whole when it is small
enough (ECCC: 2,627 stations, 654 KB with `properties=`, one request per 24 h; the SNOTEL pattern), or page until
`numberMatched` is reached. If the list is still incomplete, name no station and give no count. Pin it with a
fixture whose true nearest sits past row N in upstream order. Two related lessons from the same diff review:
the request's own filter (`STATION_NUMBER=`) does not prove which station a returned row belongs to, so check
the row's id against the one requested; and the paging axis must be tested at the radius the schema allows, not
only at the default. Related: [G8], [G6], [G206].

**Extended 2026-12-06** (`507574ef`, acis-reply-station-check) — the same check applies to a one-station
answer: ACIS `/StnData` is asked with `meta: 'sids'` and refused when no listed id part (text before the first
space) equals the requested one; a reply with no readable `meta.sids` is accepted, so an upstream shape change
cannot turn the sections off. **Adding an identity check to a reply reddens tests that serve live-captured
fixtures under invented ids** — the captures carry the real metadata (`acis-stndata-*.json` list their own
`sids`). Request an id the fixture lists, or strip the metadata from a copy where the invented id is the
point of the test (a cache-key collision case).

---

## G209 — Open-Meteo Marine's hourly sea level runs about 36 minutes early, and nothing in the response says so

**Found:** 2026-12-03, marine-modelled-tide-sst design probe. **Trigger:** rendering a time from
Open-Meteo Marine `sea_level_height_msl` (or any hourly variable treated as an instant), or
comparing it to an official tide table.

**Rule:** do not print the hourly stamp as the time of a high or low. Against NOAA CO-OPS 6-minute
predictions, the series fits best shifted +30 to +42 minutes at seven open-ocean stations (Honolulu,
Guam, Pago Pago, Midway, Bermuda, La Jolla, Wrightsville Beach), with 1-4 cm residual. The section
renders the hour that starts at the stamp. Do not add a fixed correction either: the cause (an
hourly mean stamped at the start of its hour) is inferred, and Open-Meteo documents the variable as
"Instant". In straits, sounds and estuaries the model is 1.5-4 hours off regardless, and the
response carries no signal of it. The datum is global mean sea level, which sat −0.5 to +0.7 m from
CO-OPS MSL.

**Why:** a stamp printed as a clock time is consistently early on the best-behaved coasts, and a
built-in offset would turn silently wrong the day the upstream changes its stamping.

**Verify:** `npx vitest run --project live tests/live/marine-modelled-tide.test.ts --reporter=verbose
--silent=false`. Two guards. **La Jolla (9410230), 30 minutes** beyond the rendered hour window: the
stamp-semantics check, where the model tracks the tide; red means the stamp moved, so revisit
`extremumLine`, not the tolerance. **Honolulu (1612340), 120 minutes**: the band the section states
("up to about two hours outside its window"); red means that sentence is no longer true, so the
constant and the sentence move together. Historical: on 2026-12-03 Honolulu had 7 of 8 inside; on
2026-12-09 it had 24 of 54 inside and one 102 minutes outside, which turned the old 30-minute
Honolulu guard red.

**Amended 2026-12-09 (modelled-tide-window-honesty):** a wider sweep, ten open-coast stations and 534
official highs and lows, found 394 inside the window, 514 within 30 minutes and the worst at 102
minutes (Honolulu). Where the model tracks the tide (La Jolla, Port San Luis, Atlantic City) the
official time falls a median 31-34 minutes after the matched raw extremum's stamp. The Hawaiian
spread is the model's own timing error, which no window shape absorbs, so the section states it.
**Amended 2026-12-10 (tide-guard-sensitivity, `cd7e8416`..`533cc312`):** the residual above is closed.
The render and both live guards read the window through `tideWindowBounds`, and the guards live as pure
functions in `tests/helpers/modelledTideGuard.ts`, proven offline. Two lessons for any guard on this
feed. First, measure the stamp's meaning on the parabolic vertex, not the stamp: hourly stamps put
official minus stamp anywhere in a 60-minute band, so a median of the 8 events one live run sees has
about an 8-minute standard error, while official minus vertex at La Jolla stayed within 16-38 minutes
on both measured days (median 30-31). Second, select what the section shows with the section's own
rule and clock: the listing filter, the small-range branch and `now` captured before the fetch. An
edge margin on official events skips the first hours the section lists, and an equal-height plateau
at the series edge is not reported, so the compared span starts past it.

**Evidence:** `.devdocs/archive/completed/plan-marine-modelled-tide-sst.md` (Measurements);
`tests/live/marine-modelled-tide.test.ts` (`268c935`; split `bbec6926`, 2026-12-09); `.devdocs/archive/completed/plan-modelled-tide-window-honesty.md`; `.devdocs/archive/completed/plan-tide-guard-sensitivity.md`. Related: [G72], [G206].

**Status:** active.

---

## G210 — A cached series read late needs a sample beyond the window for anything computed from neighbours

**Found:** 2026-12-03, marine-modelled-tide-sst plan review (codex-R2). **Trigger:** a cached
upstream series that a reader cuts to a window at read time ([G6]/[G7]) and then scans for
something that needs neighbours (a local extremum, a slope, a crossing).

**Rule:** size the request for the latest read, not the fetch: window end + TTL + one sample per
neighbour the computation needs. A series fetched at H:59 and read at H+1:58 has a 48 h window ending
at H+49:58; the sample at H+49 is only an extremum with H+50 beside it. `forecast_hours=50` ended the
series at H+49 and silently dropped the last high or low on late cache hits; 54 fixed it. Pin it
with a near-expiry fixture built from literals ([G160]).

**Why:** the window and the request are each correct alone; the TTL sits between them, and every
unit test reads at the fetch instant.

**Evidence:** `src/utils/modelledTide.ts` `SEA_LEVEL_FORECAST_HOURS`, the near-expiry case in
`tests/unit/modelled-tide.test.ts` (`75db5c8`).

**Status:** active.

---

## G211 — `JSON.stringify` escapes C0 controls and leaves C1, zero-width and bidi characters raw

**Trigger:** rendering a user- or file-supplied string as a JSON literal so a reader can copy it back (an alias in a
usage example, a key in a hint), and relying on `JSON.stringify` to make it visible and safe.

**Rule:** run the result through the shared class (`UNSAFE_TEXT_CHARS`, `src/utils/upstreamText.ts`) and write each
match as a `\uXXXX` escape, as `aliasLiteral` in `src/handlers/savedLocationsHandler.ts` does. The output stays valid
JSON and still parses back to the original string.

**Why:** `JSON.stringify` escapes only `"`, `\`, U+0000-U+001F and lone surrogates. U+007F-U+009F, U+200B, U+202E,
U+2066 and U+FEFF pass through raw, so a literal meant to show an invisible or direction-changing character hides it,
and a bidi override can reorder the line it sits on.

**Verify:** `node -e 'console.log(JSON.stringify("a\u202eb").length)'` prints 5 (a raw U+202E inside the quotes),
not 10.

**Evidence:** alert-shape-hardening T2, `0219b61` (2026-12-04): checked in node for each character above; the test
`saved-location-alias-literal.test.ts` pins the escaped literal and its round trip.

**Status:** active.

## G212 — The G-AIRMET snapshot an evaluation "reads" can be a forecast hour that failed to load

**Trigger:** writing render text from a `GAirmetEvaluation`'s `snapshotMs` (or `nextSnapshotMs`) that claims the
snapshot was read, such as "this part reads that one" or a match-free coverage line naming it.

**Rule:** check that some answered row has that valid time before saying it was read. Rule 6 of `evaluateGAirmets`
places a failed hour at cycle + forecast hour. A placed hour can then become `snapshotMs`, so it is tested with no rows
behind it. `beforeFirstSnapshot` (`'answered' | 'unavailable'`, `src/utils/aviationHazards.ts`) is that check for the
before-first-snapshot case. Decide such facts in the pure layer, where the rows are. Never decide them in the render
from times.

**Why:** in the plan as first written, a failed fore 0 before the first snapshot rendered "The next one is valid 21:00Z,
and this part reads that one." The very next line said the 21:00Z snapshot could not be retrieved
(gairmet-next-snapshot-failed-hour, plan-review codex R1).

**Verify:** in `evaluateGAirmets`, make `beforeFirstSnapshot` always `'answered'`. Then
`tests/unit/gairmet-before-first-snapshot.test.ts` row (a) in both describes goes red.

**Evidence:** `8e1f445`, `3732f01` (2026-12-04). Extended by the diff review: an `unavailable` snapshot is a placed
instant, so it carries the placement's own trust limit (`GAIRMET_PLACEMENT_MAX_AGE_MS`), as `failedSnapshotMs` does (`e47256f`).

**Also (2026-12-10, `ab223e5e`):** a reason code is not a count, and a fixed sentence is shared by every state that
reaches it. `incompleteReason === 'empty-pull'` is set from `answered.some(pull => pull.length === 0)`, so one or two
pulls may be empty (three empty pulls return `empty-feed` before the reason is chosen), and the same sentence renders
after an `ok` answer and after `next-snapshot`, the only two statuses that take the `empty-pull` reason. A cycle change never
takes the empty-pull reason: it renders its own sentence, which also reaches a state with no current snapshot, and a
failed pull outranks an empty one. Word such a sentence so it is true in every state the evaluator can reach for that
reason ("at least one", "this part may be missing advisories"), never "one of" or "the current snapshot"; then test
it in each of those states (`tests/unit/gairmet-snapshot-wording.test.ts`). Verify with one, two and three empty pulls
(only the first two render the empty-pull sentence), and pin the failed-hour line exactly where a failure and an empty
pull meet: both reason sentences end in the not-an-all-clear clause, so a `toContain` on it survives a failure
relabelled as an empty pull (diff review codex-F2).

**Status:** active, extended 2026-12-10. Related: [G11].

## G213 — "No request was made" read from stderr passes vacuously, because most clients log no request start

**Trigger:** a live read or test-drive row that claims a refusal (or any early exit) made no upstream request, and
reads that claim from the server's stderr at `LOG_LEVEL=0`.

**Rule:** do not count the absence of a log line as the absence of a request until the same probe shows the line on
an accepted call. The Open-Meteo archive path (`makeRequest`, `src/services/openmeteo.ts`) logs nothing when a
request starts; only a 400 warns. Use a request marker that every outbound HTTP request fires: a `--import` preload
in the child that subscribes to `diagnostics_channel` `http.client.request.start` and writes the host to stderr. It
fires for axios's native https transport. Show the marker on an accepted call first (the positive control), then
count its absence.

**Why:** a missing line proves nothing when the line never prints. A refusal that still reached the upstream would
pass such a check.

**Evidence:** 2026-12-04, historical-date-range-limits plan review codex-R2 found the vacuous check; T4 (`0f3eb3d`)
used the preload: base `1939-12-31` showed `GET archive-api.open-meteo.com`, the branch showed none.

**Verify:** run any accepted `get_historical_weather` call with the preload and confirm one `GET
archive-api.open-meteo.com` marker; at `LOG_LEVEL=0` without it, confirm no archive request line appears.

**Status:** active. Related: [G10], [G11].

## G214 — A live example of a key-granularity defect may not share the old key at all

**Trigger:** a design, test fixture or changelog that uses a real pair of points (or values) to show that a coarse
cache or single-flight key merges two answers.

**Rule:** before using the pair, compute the old key for both members with the code's own formatter
(`x.toFixed(2)`, not mental rounding) and confirm the keys are equal. Two points 0.003 apart can sit in different
2 dp cells. Then prove the pair reproduces the defect on the base: the second point must get the first point's
answer there.

**Why:** a pair that never shared the key passes every order test with the defect put back, and a changelog example
built on it describes a failure that pair cannot have.

**Evidence:** 2026-12-04, reverse-country-point-key. The design's Baarle pair (51.4417, 4.9256 → be; 51.4450,
4.9320 → nl) rounds to 51.44 and 51.45, so T2's BE/NL order cases stayed green under a 2 dp key mutation. A live
pair inside one cell, 51.4380, 4.9280 (be) and 51.4390, 4.9310 (nl), reproduced the defect on `main` (both answered
Belgium) and turns four cases red under the mutation (`fcd18029`).

**Verify:** `node -e 'console.log((51.445).toFixed(2), (51.4417).toFixed(2))'` prints `51.45 51.44`.

**Status:** active. Related: [G10], [G65].

## G215 — A per-day pick keyed by local wall-clock time cannot find its own sample again on a fall-back day

**Trigger:** a picker that returns a day's winning sample by its local `time` string, and a caller that then reads a
parallel array (an instant, an interval span) for that sample.

**Rule:** return the winning sample's index with it, and read every parallel array through that index. Never
recover the sample by searching for its time key.

**Why:** on a fall-back day two samples carry the same local wall-clock hour (two 01:00 entries). A search by key
finds the first, so an interval or instant check can run against the wrong sample.

**Evidence:** 2026-12-04, nws-heatrisk-published-wbgt plan review codex-R3. `pickDailyPublishedWbgt` returns
`sampleIndex` (`14e9987a`); the NOAA resolver reads `instantsMs[pub.sampleIndex]` for the 24 h interval guard
(`28ca0ad4`); `tests/unit/published-wbgt-pick.test.ts` holds two samples on one 01:00 key.

**Verify:** `grep -n "sampleIndex" src/utils/thermalStress.ts src/handlers/forecastThermalStress.ts`.

**Status:** active. Related: [G163].

## G216 — Sharing one upstream read between sections can erase a later section's recovery

**Trigger:** two or more sections of one answer that each read the same upstream document, merged into one read
"because the cache makes the second read free".

**Rule:** before merging, list what each section does when its read fails. The project cache stores successes only,
so a second read after a failure is a real retry. If a later section recovered that way, keep it: reuse the shared
read when it succeeded, and let the later section read again when it failed.

**Why:** the merge looks like a pure saving with caching on, but it turns one transient failure into a lost section
that used to render.

**Evidence:** 2026-12-04, nws-period-rain-amounts plan review codex-R1. The severe and winter sections of the NOAA
forecast each read the gridpoint; a severe-read failure left winter to read again and usually succeed. T2
(`0dc0243a`) shares the read and keeps `winterRead = gridpointRead.ok || !include_severe_weather ? gridpointRead :
await readGridpoint()`; `tests/unit/forecast-noaa-period-precip.test.ts` case 7 asserts two reads and the winter
lines.

**Verify:** `grep -n "winterRead" src/handlers/forecastHandler.ts`.

**Status:** active. Related: [G215].

## G217 — A national CAP availability disclosure is feed-wide, so it changes at points outside every warning polygon

**Trigger:** comparing `get_alerts` (or the summary's alerts section) between two builds at a point outside a
warning's area, after a change that makes an indexed CAP document readable or unreadable.

**Rule:** drive both builds on the same feed bodies and clock. Check the point's local warning matches and the
feed-wide availability disclosure as two separate claims. For byte identity, use a point served by an unaffected
feed.

**Why:** `unavailableCount` counts every indexed document the refresh could not load, for the whole feed
(`src/handlers/alertsHandler.ts`, the ⚠️ count and the coverage sentence chosen from it), with no polygon test.
Recovering one Argentine heat document therefore changes the Buenos Aires answer even though no Buenos Aires
warning moved. A byte-identity probe at "an unaffected Argentine point" reports a false regression.

**Verify:** at an out-of-area point of the changed feed, the branch's local matches equal the base's and the
unavailable count differs by exactly the number of documents the change recovered.

**Evidence:** 2026-12-05, smn-forms-host plan review (codex-R1), fixed in the impl plan before the run.

**Status:** active. Related: [G10], [G33].

---

## G218 — A host string in `src/services/` that is never requested still trips the host-inventory drift guard

**Trigger:** adding a hostname literal to a file under `src/services/` that the code does not fetch: an alias key,
a refused host named in a comment-free constant, an attribution URL.

**Rule:** place the host in `NON_REQUEST_HOSTS` in `tests/unit/status-handler.test.ts` with its reason, in the same
commit. That is a lock edit (F12); say so in the commit body.

**Why:** the guard scans every `src/services/*.ts` that imports a network client for host strings and requires each
to be placed exactly once in `STATUS_PROBED_HOSTS`, `STATUS_NOT_CHECKED[].hosts` or `NON_REQUEST_HOSTS`. It cannot
tell a host that is fetched from one that is only rewritten away.

**Verify:** `npx vitest run tests/unit/status-handler.test.ts -t "places every observed host exactly once"`.

**Evidence:** 2026-12-05, smn-forms-host T1 (`2786f822`): the `ar` feed's `linkHostAliases` key
`forms.smn.gob.ar` failed the full gate until it was placed in `NON_REQUEST_HOSTS`.

**Also:** an address in a sentence of a feed row (the publisher's own site) counts as a host.

**Status:** active. Lint candidate: no (the guard is the check).

---

## G219 — Adding a row to a parameterized test table can shift a control that indexes the table by number

**Trigger:** adding a row to a test table such as `SITES` in `tests/unit/shared-pull-sites-caller-logged.test.ts`
when any test outside the parameterized block reads a row by numeric index (`SITES[6]`).

**Rule:** grep the file for `<TABLE>[` before inserting. Append the row at the end, or make the consumer
select its row by name.

**Why:** the parameterized block runs the new row green, while a separate test now reads a different row's
fixture or request matcher. The red shows up in another provider's test, far from the edit.

**Verify:** `grep -n "SITES\[" tests/unit/shared-pull-sites-caller-logged.test.ts` before and after; each index
still names the same site.

**Evidence:** 2026-12-05, ea-flood-warnings plan review (codex-R1): JMA at `SITES[6]` and MET Norway at
`SITES[8]`; T2 appended the EA row after `metno getForecast`.

**Status:** active. Lint candidate: no.

---

## G220 — A garnish step ahead of a fallback can spend the time the fallback and its sibling sections need

**Trigger:** adding a source step in front of an existing fallback inside one tool call (a cascade such as
`getClimateNormals`: NCEI → ACIS → Open-Meteo), when other sections of the same answer (the records line) run
after it on the same tool budget.

**Rule:** cap each request of the new step below the request timeout, and skip the step when
`remainingToolBudgetMs()` cannot cover its worst case plus one `MIN_RETRY_ATTEMPT_MS` for the fallback **and one for every
section that runs after it** (the records line). Set the cap from measured
latency (time several cold requests), never from a guess: a cap below the upstream's tail turns a slow answer
into a silent fallback.

**Why:** an uncapped garnish step inherits the full request timeout, so a slow upstream spends the budget and the
fallback and the sibling sections start too late to answer. A cap that is too tight fails the other way, and
because the step is garnish the failure is one log line, so nothing in the output says the better source was lost.

**Verify:** a test under a real `runWithToolBudget` with fake timers in which the new step's requests time out:
the fallback starts with at least `MIN_RETRY_ATTEMPT_MS` left and the sibling section renders. Live: time four
or more cold requests and compare with the cap.

**Evidence:** 2026-12-05, acis-normals. Plan review codex-R1 found the uncapped ACIS step; the 2.5 s cap then cut a
2.71 s MultiStnData answer (measured 1.17 / 0.21 / 0.21 / 2.71 s) and sent two live reads to Open-Meteo; `3ba6beb3`
raised it to 5 s. Diff review codex-B1 then found the 15 s reserve covered the fallback but not the
records line after it; `27c6af5c` reserves both (skip at 20 s left).

**The reverse case — a new fallback behind an old display-only step (2026-12-06, lookup-failed-alerts-fallthrough,
codex-B1):** adding a fallback *after* an existing step inherits that step's spend. `handleNoaaAlerts` awaited the
station-timezone lookup (`/points`, used only to print times) before `getAlerts`; the new Google fall-through on an NWS
refusal got what was left, and the path is entered after a failed country lookup that has often already spent 30 s.
A 25 s `/points` turned a healthy Google answer into a timeout error. Order the decision first: read the verdict that
picks the branch, then run the display-only step on the branch that uses it (`a5dd33d0`).

**A budget-derived cap, and a cold sibling with serial requests (2026-12-07, acis-multistn-latency):** when the cap
is computed from the budget (`acisStationListTimeoutMs`: remainder less a reserve less a 1 s margin, 5-20 s) rather than
fixed, keep the skip gate counting the step at its floor and size the **reserve** for what runs after. Count every
serial request of a sibling's cold path: the records line is `/StnMeta` then `/StnData`, so it needs two attempts, not
one (codex-R2), and count the station pick at its measured tail, not one attempt: `/StnMeta` max 8.62 s, and an empty first box adds a second `/StnMeta` (diff review codex-B1; reserve 25,000 ms). Keep the margin: `budgetTooShort` admits only `remaining > minimum`, so a step that
runs exactly to `remaining − reserve` lands on the next gate and is skipped (`7bb53c10`; mutating the margin to 0 turns
the observed days-admitted rows red). Under the real `withRequestDeadline` the deadline timer is armed before the inner
adapter, so a fake answering exactly at the cap loses the tie; a wrapped-mode test answers at cap − 1 ms.

**Status:** active. Lint candidate: no.

---

## G221 — ACIS MultiStnData rejects `smry: "cnt"`; a day count is a threshold reduce

**Trigger:** asking RCC ACIS for a per-station count of reported days (`MultiStnData` with `smry`), for example to pick a station whose
record covers a range.

**Rule:** use a threshold reduce that every reported value passes: `{ name: 'maxt', smry: 'cnt_ge_-99', smry_only: 1 }` for
temperature, `{ name: 'pcpn', smry: 'cnt_ge_0', smry_only: 1 }` for precipitation. A zero count comes back as `"M"`, not `"0"`;
`cnt_ge_0` counts trace (`T`) days.

**Why:** `"cnt"`, `{ reduce: "cnt" }`, `"count"` and `"mcnt"` each answer HTTP 200 with `{"error": "bad args: ('elem_0', 'elem_1')"}`,
and the design and the plan both named `cnt`. A parser that does not refuse an `error` body reads that as "no stations".

**Verify:** one live POST with the planned `elems` before writing the parser (CLAUDE.md, "Verify documented shapes live"); the body
has `data`, not `error`.

**Evidence:** 2026-12-05, acis-observed-daily T1 (live capture); Boulder June-November `cnt_ge_0` = 183 = 153 numeric + 30 `T`.

**Status:** active. Lint candidate: no.

---

## G222 — An inner deadline can settle while the handler's fallback waits on the same parked fake

**Trigger:** a fake-timer handler test parks a dependency (a promise that never resolves, or resolves late) and expects the
whole handler to settle when an inner deadline fires.

**Rule:** trace the post-deadline fallback before choosing fixtures. If it reads the parked dependency again, give that call its
own finite answer or choose a fixture that skips the second read. For a timer-backed late answer, assert settlement at the
deadline, then advance the test's own timer to drain the late answer before counting outstanding timers.

**Why:** `get_river_conditions`' Canada arm settles on its deadline, but an empty NWPS list makes the handler call
`resolveCountryCode` a second time with no deadline, so a test parked at Toronto with no NWPS gauge never settles. The existing
Toronto lock dodges it with an in-radius gauge.

**Verify:** the test's handler promise settles under `advanceTimersByTime`, and `getTimerCount()` is 0 at the end.

**Evidence:** 2026-12-05, canada-arm-queue-deadline plan review (codex R1); T2 cases b-d.

**Status:** active. Lint candidate: no.

---

## G223 — A fake that reports at t = 0 cannot tell "measured from the call" from "measured from the report"

**Trigger:** a deadline or budget is re-armed from a callback (a queue-wait observer, a progress hook) that the real code fires
some time after the clock it is measured from started.

**Rule:** at least one test fires the callback after the clock has advanced, and asserts the deadline lands where "from the
start" puts it, not where "from the callback" would.

**Why:** in canada-arm-queue-deadline T2 every fake reported its queue wait synchronously at t = 0, so a mutant that re-armed at
`target` from the report time (not `target - elapsed`) survived cases a-g. Case e4 (report 1 s after the call, wait 2 s,
deadline 5 s from the call) killed it.

**Verify:** mutate the re-arm to ignore elapsed time; one test goes red.

**Evidence:** 2026-12-05, canada-arm-queue-deadline T2 mutation M6.

**Status:** active. Lint candidate: no.

---

## G224 — A cap below the client timeout, set from one probe's cold worst case, can be broken by the next cold read

**Trigger:** choosing a per-request cap shorter than `API_TIMEOUT_MS` for a garnish request whose cold latency was measured once
(a single probe session, one area).

**Rule:** a cap that shortens the default wait needs the cold tail from more than one session and more than one area, and the
G11 cold read must come before any warm-up. Prefer a cap equal to the default `API_TIMEOUT_MS` when the gain you want is the
stated failure, not a shorter wait; it then binds only for an operator who raised the timeout.

**Why:** ea-typical-range-failure set 20 s against a measured York cold worst case of 14.9 s (1.34x). The next cold York call
cut 2 of 5 detail requests at 20 s and rendered "not checked" where `main` would have waited and shown the range. Uncapped
re-times minutes later stayed under 15.2 s: the tail is real but rare, so one probe does not find it.

**Verify:** the cold read in a fresh process at a point nobody has queried that session; zero cap-length failures.

**Evidence:** 2026-12-05, ea-typical-range-failure T4 HALT; rev 2 raised the cap to 30 s (Dan's call). 2026-12-21, firms-empty-file-freshness: a 5 s FIRMS probe cap set from one session's
~0.1 s reads; the live read then saw a 112-byte FIRMS file take 5.18 s cold, and the cap went to 10 s (`4d09edea`).
2026-12-12, pacific-marine-observations T5: a 10 s cap was set from probes of 3.3 to 8.8 s; live, 4 of 25 requests took over 10 s
to the first byte and 2 of 7 cold servers printed the failure line on a working feed. The cap is now 30 s.

**Status:** active. Lint candidate: no.

**More evidence, 2026-12-26** (marine-slow-sections): 24 AODN requests in one hour, median 5.4 s, slowest complete answer 24.7 s, one with no byte after 60 s, 5 over 12 s. The feed
was slower than on 12 December. The section waits 20 s; the request keeps its 30 s and fills the cache.

---

## G225 — A handler test with an invented national CAP country key falls through to Google and renders ✅

**Trigger:** writing a `handleGetAlerts` (or summary) test that drives a test-only `NationalCapFeed` through
the `feeds` constructor option of `NationalCapService`.

**Rule:** key the test feed under a **shipped** country code (`nz`, `br`, …) and stub `reverseCountry` to return
it. The service accepts any key, but the handler routes to national CAP only when
`isNationalCapCountry(countryCode)` (`src/services/nationalCap.ts:325`, read at `src/handlers/alertsHandler.ts:230`)
is true for the shipped map. Any other key skips national CAP and reaches the Google fallback.
The handler also takes the trim wording ("within the index window" or "in the feed") from the shipped feed, not from
the stub. Only `mx` and `br` have an index window, so a windowed row uses one of them.

**Why:** a refusal test keyed `ww` passed at the service and then, at the handler, rendered the Google path's
`✅` — the opposite of what the row meant to pin, and green for the wrong reason (G54 class).

**Verify:** the handler row goes red when the parser fix is reverted (the plan's M1); a fake key never does.

**Evidence:** 2026-12-05, windowed-rss-checked-index T2 (`626e736c`), subagent Surprise. Extended 2026-12-11, cap-expired-only-wording (`a87cb617`), plan-review
`codex-R1`: a windowed row planned on `ar`, which has no window.

**Status:** active. Lint candidate: no.

---

## G226 — A rare upstream shape is proven through the built server with a preload, not by waiting for it live

**Trigger:** a fix for an upstream answer that a live sample cannot reproduce on demand (a nulled body, a
one-off error shape), where G11 still asks for the rendered text through `dist/`.

**Rule:** start the built server with `NODE_OPTIONS=--import <preload>`. The preload imports the same
`dist/services/<svc>.js` the server loads (an absolute path resolves to the same module instance) and wraps the
service class's prototype method: call the real method, then rewrite its answer into the rare shape. Run three
modes: the rare shape with the real fallback, the rare shape with the fallback degraded too, and the same preload
against the base build. The first mode should match the unstubbed answer when the fallback reaches the same data,
which is the strongest proof the substitute renders as a real answer would.

**Why:** unit fakes prove the branch logic but not the wiring through the factory, the cache and the render. A
live sample can show the shape zero times in fifty (0/48 stations on 2026-12-05), so a "no nulled body seen"
live read proves only byte-identity, not the new path.

**Verify:** the preload's own log shows the real value it replaced, and the base build under the same preload
shows the old symptom.

**Evidence:** 2026-12-06, noaa-nulled-latest-observation T3 (`b0035a9c`): nulling KMDW's `latest` on base
rendered visibility only. The branch rendered md5 equal to the unstubbed answer with the real list. With the
list's first entry nulled it showed the 11:45 PM reading at its true 42-minute age. With the list rejected it
rendered the old answer.

**Second shape — a preload that patches a package rather than a built module (2026-12-06, failed-lookup-border-fallback
T4).** `.claude/scratch/day-run/stub224/nominatim-stub.mjs` patches `axios.create` imported from
`${STUB_REPO}/node_modules/axios`. A base worktree has its own `node_modules`, and Node caches ESM by resolved file URL,
so a preload pointed at the primary checkout patches a different `axios` instance and the base server silently calls
live Nominatim. Pass each server its own `STUB_REPO` (the worktree for base, the checkout for the branch) and set
`STUB_LOG` on both: the same hit count on both sides (14 `/reverse` hits each for 15 calls, 2026-12-06) is the
proof that both ran stubbed. Raised by plan-review gemini R1.

**Status:** active. Lint candidate: no. Related: [G11], [G213], [G125], [G10].

---

## G227 — A GIBS `default` tile URL is not one scan: its servers answer different scans at the same moment

**Trigger:** reading, printing or comparing anything time-dependent about GIBS live imagery
(`GOES-East_ABI_GeoColor`, `GOES-West_ABI_GeoColor`, `Himawari_AHI_Band13_Clean_Infrared`) at the WMTS
`default` time — a scan-time line, a composite of several tiles, or a base-vs-branch pixel comparison.

**Rule:** a `layer-time-actual` value labels the one response it came on, and nothing else: not the
URL, not the layer, not the next fetch. Keep it with the bytes it labels (in the tile cache entry and the
composite cache entry), summarize a window's tiles as one time only when they all agree, and say "range"
when they do not. A user-facing time for a URL the client fetches later carries the "as reported when this
answer was made" qualifier. For a pixel A/B of a satellite composite, do not compare two live runs: record
every GIBS response on the base run and replay the same bytes and headers on the branch run with a
`NODE_OPTIONS=--import` preload that wraps `axios.create` (G226's technique); the same preload rewrites the
header for the absent / garbled / future stubs. An off-disk tile (334-byte transparent PNG) carries no
`layer-time-actual` at all.

**Why:** on 2026-12-06 six identical GOES-East requests within seconds answered 08:10 five times and 08:40
once; a Himawari GET said 08:30 between two HEADs saying 08:40. One Kansas composite window of nine tiles
mixed three scans (08:40, 09:00, 09:10), and the HEAD of a tile said 09:00 while the GET of the same tile in the
same call said 08:40. Two live base/branch runs back to back differed in 174,016 of 262,144 composite pixels
(GOES-East) and 29,394 (GOES-West) with no pixel code changed; record/replay gave 0 on all three satellites.
A "printed time matches a later `curl -I` within one scan interval" check fails for the same reason (20 min
apart at Kansas), so that check is advisory on GOES.

**Verify:** `curl -sSI` the same GOES tile URL six times in a row and read `layer-time-actual`; more than one
value is this trap live.

**Evidence:** 2026-12-06, satellite-scan-time T2/T4/T5 (`c4e8119e`, `de625676`, `e8992cdd`); preload at
`.claude/scratch/satellite-scan-time/gibs-rr.mjs` (scratch, not committed).

**Status:** active. Lint candidate: no. Related: [G7], [G10], [G226].

---

## G228 — `processEntities: true` alone leaves valid numeric references raw and drops invalid ones

**Trigger:** constructing a `fast-xml-parser` `XMLParser` over upstream XML with `processEntities: true`,
or copying another parser's options and calling them "the same".

**Rule:** pass `entityDecoder: XML_REFERENCE_DECODER` (exported from `src/utils/capParse.ts`) beside
`processEntities: true`. Without it, the parser's default decoder handles only the five predefined entities. A
valid numeric reference (`&#x8B66;`) stays literal text, and a reference to an invalid code point (`&#0;`,
`&#xD800;`, `&#x1;`) is **silently deleted**. The shared decoder decodes numeric references in one pass and
keeps an invalid one as literal text. A parser that turns entities off on purpose (`tropicalCyclones.ts`, KML)
says so in a comment.

**Why:** the two defects point in opposite directions, so a test that checks only one passes. A comment that
says "the same options as capParse" went stale when CAP gained the decoder in v1.61.0 and JMA did not.

**Verify:** `node -e "const {XMLParser}=require('fast-xml-parser');console.log(JSON.stringify(new XMLParser({processEntities:true}).parse('<a>x&#x1;y&#x8B66;z</a>').a))"`
prints `"xy&#x8B66;z"`.

**Evidence:** 2026-12-06, jma-numeric-references T1/T2 (`2f9e035d`, `64e29693`). The before-fix control
for `tests/unit/jma-parse-numeric-references.test.ts` failed 7 of 11, including the three invalid-reference
rows, which came back with the reference removed.

**A test of the shared decoder proves nothing about a parser unless it goes through that parser**
(2026-12-06, diff-review codex MJR-1). A case that calls `XML_REFERENCE_DECODER.decode` directly passes
with the option removed. Run each input through the public parse function and compare it with
`XML_REFERENCE_DECODER.decode(input)` (`c9e3695f`). With the option removed, that table goes red.

**Status:** active. Lint candidate: yes. A grep test could require `entityDecoder` on every `new XMLParser({`
in `src/` that sets `processEntities: true`. Related: [G3], [G116].

---

## G229 — Moving an input onto an existing failure path inherits that path's own wrong answers

**Trigger:** a change turns a class of upstream answer that used to produce a value (or an empty result) into a
thrown failure, so every consumer now takes its existing "lookup failed" fallback for it.

**Rule:** read the fallback's rendered output, through `dist/`, at a point on each edge of the fallback's own
predicate (a bounding box that is wider than the jurisdiction), for every consumer, before claiming the new input
"takes the existing fallback". Trace the failure flag through each provider return and any composite tool: a
reader-facing note may render on one route and not another. Record any wrong answer the fallback gives as its own
finding, since it is reached today by real failures (timeouts, rate limits) too.

**Why:** the fallback was judged for rare outages, not as the normal route for a new class of input. The
`isInUS` box contains southern Canada, so a failed country lookup at Toronto answers wildfire from NIFC with "✅
No active wildfires … currently clear" and rivers from NWPS with "No river gauges found" and no coverage note.
Unit tests of the classifier and a byte-identical live run both pass over it.

**Verify:** a stubbed failing lookup (a loopback `/reverse` via `NODE_OPTIONS=--import`, G226) at a box-edge point
outside the jurisdiction, every consumer tool, base and branch.

**Evidence:** 2026-12-06, reverse-country-normalised T2 (`512e3679`): a stubbed `usa` and a stubbed 629 rendered
the same NIFC all-clear at Toronto on both builds; base had sent `usa` to FIRMS. Roadmap row 238. Review
candidate from codex (plan review): the lookup-failure flag reaches only the render paths that receive it
(`alertsHandler.ts:222-224`, `wildfireHandler.ts:326-328`, `riverConditionsHandler.ts:536-550`).

**Status:** active. The Toronto all-clear itself was closed by row 238 (v1.69.17): an empty NIFC / NWPS answer after a
failed lookup inside the box now says coverage could not be confirmed. The rule stands for the next fallback.
Lint candidate: no. Related: [G53], [G226], [G19], [G46].

## G230 — An ACIS station list is not a US list; its only country signal is `state`, and Mexico's is whitespace

**Trigger:** code that picks an RCC ACIS station (`/StnMeta`, `/MultiStnData`) near a border, or that treats an ACIS
answer as "a US station" because the point passed `isInUS`.

**Rule:** decide a station's country from its ACIS `state` field, requested explicitly in `meta`: a US state, DC or
territory postal code is US; anything else (a Canadian province, or the blank Mexican value) is not. Trim before you
compare. Do not use the GHCN id prefix: not every station lists one. Filter on the *station's* country, not only the
point's: a point gate cannot fix a US point that is handed a foreign station.

**Why:** ACIS serves Environment Canada and Mexican GHCN stations beside US ones. Without a station filter, Detroit
(us) took its records from WINDSOR RIVERSIDE, ON, and Fort Erie (ca) from BUFFALO NIAGARA INTL, NY. Mexican stations
carry `state: '  '` (two spaces), not `''` and not a missing key, so an exact `=== ''` test misses them.

**Verify:** live `/StnMeta` with `meta` including `state` over a 0.25° box at Detroit, Fort Erie and Tijuana; every
station carries the key, Tijuana's `MXN…` stations read two spaces.

**Evidence:** 2026-12-06, us-normals-country-gate T2 (`34450e23`): live probe of six boxes (Detroit MI/ON, Fort Erie
NY/ON, Tijuana CA/blank, San Juan PR, Honolulu HI, Anchorage AK); fixtures `tests/fixtures/acis-stnmeta-*-state.json`.
Roadmap row 212.

**Status:** active. `findRecordsStation` applies it (`US_STATION_STATE_CODES`, `src/services/acis.ts`); the ACIS normals
and observed-days station searches are point-gated by `isUsStationPoint` instead and do not read `state`.
Lint candidate: no. Related: [G48], [G53].

## G231 — A claim about what a composite shows is tested on the finished picture, not on a layer's alpha

**Trigger:** code that decides a sentence about a rendered image ("with coastlines and borders", "no outlines in view",
any "the map shows X") from one input layer before the layers and the marker are composed.

**Rule:** decide the claim from the finished picture: snapshot the canvas before the layer's blend, blend, and test
for a visible change (an RGB channel delta, here ≥ 32) outside anything drawn on top afterwards (here a clear radius
of 8 px round the marker). Only "no pixel has alpha > 0" may short-circuit toward the *weaker* claim; an alpha ≥ 128
test is not a superset (an alpha-32 white stroke on black changes a channel by 32). **Scope the sentence to what was
measured:** a delta of one overlay says nothing about the layers under it, so the denial is "No coastline or border
outlines show in this view.", never "No coastlines … show" — the base map (OSM land/water, raw GeoColor) can show the
coast itself, e.g. while `Reference_Features` serves blank 200s (G72). Test both contrast directions (an outline can
darken as well as brighten). Sweep real points where the claim is marginal and read the images (G11) before you pick
the thresholds.

**Why:** the outline layer had opaque pixels at Easter Island and Kiritimati, so the reply said "with coastlines and
borders", but the island sat under the marker and the surviving pixels were dark teal (RGB ≈ 0, 18, 18) on a
near-black night scene: nothing showed. The roadmap row's own fix (alpha ≥ 128 outside the marker footprint) still
left 8 pixels at Easter Island; outline pixels touching the marker merge into its halo, so the footprint alone is
not enough either.

**Verify:** a live satellite composite at Easter Island (−27.11, −109.35) and Kiritimati (1.87, −157.4) says
*No coastline or border outlines show in this view.*; London says "with coastlines and borders".

**Evidence:** 2026-12-07, imagery-outline-claims T1/T2/T4 (`1218c76f`, `3f7420fc`, `b00ddebb`); design sweep in
`.claude/scratch/imagery-outline-claims/` (scratch). Roadmap row 234. Scoped sentence and both-direction rows: diff-review codex B1/M1, 2026-12-07.

**Status:** active. `hasVisibleChangeBeyondMarker` (`src/utils/composite.ts`) applies it to satellite composites;
radar still classifies by the service's alpha tag, safe only because radar "drawn" says nothing. Note: the claim is
about the map, not the point — at Ascension the ring that shows is St Helena's. Lint candidate: no. Related: [G11],
[G53], [G7].

## G232 — A forecast labelled "Tonight" / "Tomorrow" is relative to its issue time, not to the reader's now

**Trigger:** rendering an upstream forecast whose period labels are relative words (`Tonight`, `Tomorrow`,
`Tomorrow Night`, `Day 3`) from a bulletin that can still be fresh after the local day has turned.

**Rule:** anchor every relative label to a date derived from the bulletin's **issue** instant in the point's zone,
never from the clock at read time: `- **Tonight (Sun Dec 6):** …`. Map the period to a day offset from the issued
local day by the feed's own fixed period meaning, verified on captured issues at each issue hour; a period outside the
known set renders with no date rather than a guessed one. Pin a test that reads a late-evening issue after local
midnight.

**Why:** ECCC's AQHI period forecast issued at 22Z carries `period_2` = "Tonight". Read at 06Z the next day, still
inside the 24 h freshness window, a bare "Tonight" names the night that has already passed and "Tomorrow" names
today.

**After the local day has turned, say so beside the issue time.** The dates alone left the word "Tomorrow" on today's line from midnight to about 6 AM (2026-12-26, small-faults-1227).

**Verify:** a Toronto 22Z AQHI issue read at 06Z the next day renders `Tonight (<issue's local date>)` and
`Tomorrow (<the next date>)` (`tests/unit/eccc-aqhi.test.ts`).

**Evidence:** 2026-12-07, eccc-aqhi T2 (`34f2e11b`); plan-review codex R3. Period meaning checked on 11Z and 22Z
captures (`period_1` Today, `2` Tonight, `3` Tomorrow, `4` Tomorrow Night, `5` Day 3).

**Status:** active. `PERIOD_DAY_OFFSET` in `src/utils/ecccAqhi.ts`. Lint candidate: no. Related: [G162], [G203].

## G233 — Consecutive prose lines joined by one newline render as one Markdown paragraph

**Trigger:** designing or rendering a block of separate statements (`**Base:** …`, `**Next 7 days:** …`) that a
plan's copy block shows on consecutive lines.

**Rule:** a line that must stand alone is a list item (`- **Label:** …`), or is separated by a blank line. Never rely
on a single `\n` between prose lines: Markdown joins them into one paragraph, and the reader sees one run-on line.
Pin the copy whole in a test so the separator is part of the contract.

**Why:** the agriculture plan's GD3 copy block showed four bold summary lines one per line; the T1 formatter joined
them with `\n`, which a client renders as one paragraph. Tables and headings were unaffected, so the defect showed
only in the prose block.

**Verify:** `tests/unit/agriculture.test.ts` pins `- **Base:** …` / `- **Next 7 days:** …` as list items.

**Evidence:** 2026-12-07, agriculture-tool T1 (`eb4fead3`), found by the orchestrator reading the formatter.

**Status:** active. Lint candidate: no (prose shape). Related: [G65].

**Since `feat/header-lines`:** the dispatch passes every finished answer through `separateLines` (`src/utils/answerLines.ts`), and `answer-lines-dispatch.test.ts` guards all tools. A handler may use single line breaks; text that belongs to the line before stays on that line. A list inside a `- ` item indented two spaces needs four spaces; three makes it a sibling. A test that compares dispatched text with a handler's text applies the pass. Still active: prompts and documents do not go through it.

## G234 — A live test under the live project's `retry: 1` replays a weighted upstream request on any assertion failure

**Trigger:** writing a `tests/live/` test whose one request is expensive against a per-IP quota (Open-Meteo archive:
a 1950-to-last-year two-variable pull weighs about 397 of 600 a minute and of 10,000 a day).

**Rule:** give such a test `{ retry: 0 }`, check the upstream's rate-limit error **first** and skip with a line that
says the contract is unverified (never a pass), and count its pull in the run's quota budget, spaced at least 60 s
from the last uncached call. Never run base and branch live probes of that request at the same time.

**Why:** the live project sets `retry: 1` (`vitest.config.ts`), so a post-fetch assertion failure fires the request
again inside the same minute, which spends most of the window twice and can push the run into a 429. A 429 swallowed
by the transport-failure skip reads like an upstream outage, so a suite where the contract was never checked looks
green.

**Extension (2026-12-24, steady-tests).** The project's retry also starts a test's own counter again: a
loop of "at most 5 asks" is 10 at worst. A pass on the retry shows as `(retry x1)` and can hide a real
mismatch, so a test that looks for a difference between two answers has `{ retry: 0 }`.

**Verify:** `tests/live/climate-trend.test.ts` declares `{ retry: 0 }` and checks `RateLimitError` before
`isOpenMeteoTransportFailure`.

**Evidence:** 2026-12-07, observed-climate-trend plan review codex-R3, landed in T3 (`73d80afb`). The same day the
archive host answered `Daily API request limit exceeded` from about 13:00 UTC to the 00:00 UTC reset, and the
agriculture run lost its archive reads to it the day before.

**Status:** active. Lint candidate: maybe (a `tests/live/` file that names the archive host without `retry: 0`).
Related: [G9], [G175].

## G235 — `O_NOFOLLOW` without `O_NONBLOCK` blocks on a FIFO before `fstat` can refuse it

**Trigger:** a synchronous `openSync` for reading a path someone else could have created (a cache entry, a
file under `~/.weather-mcp/`), followed by an `fstat` `isFile()` check.

**Rule:** open with `constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)`, then
`fstatSync` and refuse anything that is not a regular file. On a regular file `O_NONBLOCK` changes one thing: while
another program holds a write lease on it, the open fails with `EAGAIN` at once and does not wait. For a read that
follows symlinks, use `readRegularFileSync` (`src/utils/regularFile.ts`): `O_NOFOLLOW` belongs only where a link must
be refused.

**Why:** POSIX `open(2)` of a FIFO for reading waits for a writer. The `fstat` that would refuse the FIFO runs
only after the open returns, so a planted FIFO stalls the event loop, and with it every tool call, before any
check runs. `O_NOFOLLOW` refuses a symlink, not a FIFO.

**Verify:** `tests/unit/archive-table-store.test.ts`, the FIFO row: the mocked `openSync` sees `O_NONBLOCK` in
its flags. Removing the flag turns that row red (checked 2026-12-07). Also `tests/unit/regular-file.test.ts`, `opens
without waiting, and follows symlinks`: it checks the flags, because a wrong flag hangs a pipe test and does not fail it.

**Evidence:** 2026-12-07, archive-disk-cache T1 (`34f97bba`); plan review codex-R1 found the design listed "a
FIFO" as handled by the post-open `fstat`.

**Status:** active. Lint candidate: no. Related: [G101], [G102].

## G236 — A persisted table derived from a bad upstream body outlives the process that fetched it

**Trigger:** writing a value computed from an upstream response to disk (or any store that survives a restart),
where the computation tolerates a malformed or empty body by returning a shape-valid "empty" result.

**Rule:** gate the persistent write on the **response**, not only on the derived value's shape. Write only when
the body is the complete answer the request asked for (for normals: the full 10,958-day 1991-2020 axis and three
arrays of that length, `isCompleteNormalsResponse`). Keep the in-memory write and the returned value unchanged.

**Why:** `computeNormalsTable` turns `{}` or a truncated body into a valid all-`null` table. In memory that costs
one process; on disk the transient fault becomes permanent, because the closed-period store has no expiry and the
table validates on every read.

**Verify:** `tests/unit/openmeteo-normals-disk-cache.test.ts`, the R2 rows: a `{}` and a truncated body leave no
disk entry, and a later complete body is written and read by a third instance.

**Evidence:** 2026-12-07, archive-disk-cache T3 (`72e34fe7`); plan review codex-R2.

**Status:** active. Applies to row 193's climate-trend table when it adopts the store. Lint candidate: no.
Related: [G4], [G8].

## G237 — A dataset's name does not say which normals period it holds: CDO `NORMAL_DLY` is 1981-2010

**Trigger:** labelling the period of climate normals read from an upstream dataset, or adding a normals source.

**Rule:** state the period a dataset actually holds, verified by comparing one station-day against the
period-specific files NCEI publishes (`data/normals-daily/1981-2010/access/<id>.csv`, and the access service's
`normals-daily-1991-2020`). Never infer it from the dataset name, its "reference year" or another source's label.
NCEI's CDO v2 `NORMAL_DLY` / `NORMAL_MLY` (`src/services/ncei.ts`) is the **1981-2010** normals; RCC ACIS station
normals and the Open-Meteo computed normals are 1991-2020.

**Why:** the keyed NCEI arm shipped labelled "Climate normals based on 1991-2020 data" because one period line served
every source. CDO's `/datasets/NORMAL_DLY` metadata names no period (`mindate` 2010-01-01, `maxdate` 2010-12-31).
The two periods differ by tenths of a degree, so nothing looked wrong; README had already hedged that the two services
"are not guaranteed identical" without knowing why.

**Verify:** `tests/unit/normals-ncei-render.test.ts` asserts no NCEI-arm output contains `1991-2020`.

**Evidence:** 2026-12-08, climate-context-station-lines design: Boulder (`USC00050848`) 07-15 — CDO 88.2/57.6 °F,
1981-2010 file 88.2/57.6, 1991-2020 dataset 88.4/57.3. Fixed in `6cc3bf85`.

**Status:** active. Lint candidate: no.

## G238 — A paged collection is complete only by every page's signals, never by the last page alone

**Trigger:** reading an OGC API / pygeoapi collection (GeoMet, ECCC hydrometric, ECCC AQHI) or any
feed that pages with `numberMatched` and a `next` link, where an empty or short answer renders as
"none" (an all-clear, a no-station line).

**Rule:** keep the largest valid `numberMatched` seen on any page of the read, and call the read
complete only when the last page has no `next` link **and** that largest count is absent or not
greater than the features read across all pages. A page that adds no features while the read is
incomplete stops the read *as incomplete*. A count that disagrees with the features read is
reported only when it is greater than them. Compute the next offset from the raw rows read; never
request the upstream `next` href. Count completeness on **distinct** features, so a row repeated across
pages never satisfies the count. GeoMet's identity is the GeoJSON `id` together with
`properties.feature_id`: `feature_id` names a warning *area*, and live (2026-12-08) one area carried two
active alerts, so deduping on it alone hides a real warning.

A single-page reader may refuse any `next` link, and then its `limit` must sit well above the largest
real answer: GeoMet sends `next` whenever the rows returned equal `limit`, even when nothing follows
(live 2026-12-13, `swob-realtime`: `limit=11` on 11 matches gave 11 rows and a `next` link).

**Why:** judging completeness on the last page alone lets an empty final page that omits both
signals erase page 1's shortfall: page 1 says `numberMatched 3` with one feature, page 2 answers
`features: []` with no count and no link, and the read is cached and rendered as complete. Taking
the count from the last page alone also yields "M − N more" of zero or less after a capped stop.

**Extension: a page's own `numberReturned` above its rows is a third signal.** The missing rows count on top of
the **distinct** rows read so far; the page's count is never the total of the read. A count below the rows is
ignored. Rows read later can be other rows than the missing ones, so reaching that total proves nothing: after any
short page the read is complete only when the largest `numberMatched` equals the distinct rows read. Keep that count
apart from the inferred total, or a tie between the two hides it.
Evidence: 2026-12-19, geomet-alert-envelope: two narrower rules each let a lost row pass (found by the T1 builder,
then by diff review codex B1).

**Verify:** `tests/unit/geomet-paging.test.ts` (the rev-1 row "page 2 drops the count", the
"later, smaller numberMatched" row and the block "short pages and error bodies").

**Evidence:** 2026-12-08, alert-feed-completeness T1 (`18826f1a`); distinct-feature rule and the
`feature_id` finding in `afda2810` (diff-review `codex-C1`). Filed as `codex-R3` of that
plan's review, against the impl plan's last-page rule before any code was written.
The single-page case: canada-swob-observations T1 (`84f229bb`), `src/utils/swobReadings.ts`.

**Status:** active. Related: [G4] (a 200 is not data), [G8] (a trimmed list is never "none"),
[G197] (read `numberMatched` through a finite-number guard).

---

## G239 — A CAP reference names a message (sender, identifier, sent), not an identifier

**Trigger:** reading CAP `references`, or writing any rule that retires, supersedes or links CAP records by
identifier (MeteoAlarm, national CAP feeds, a new CAP feed).

**Rule:** match a reference to the message it names: compare the full `sender,identifier,sent` triple through
`capIdentityKey` when both sides carry one. A bare or partial reference retires only a **unique** message (copies with
one full key count once); an ambiguous one, or a full triple that names no message present, retires nothing. A
reference to the holder's own full key is inert, and copies of the holder are never its targets. A fixture that sends
a full triple must name its target's real triple: a placeholder `sender` or `sent` names a different message.
The same triple decides **copies**: a CAP feed that lists one message twice is collapsed before the lifecycle filter
(national CAP and MeteoAlarm both do, see below), and a parser narrows
`sender` and `sent` to strings at the parse boundary, because `capIdentityKey` tests truthiness while the filter's
`fullIdentityKey` requires strings. Unnarrowed, a numeric `sent` keys two distinct messages alike in the collapse and
not in the filter, and one warning vanishes.
**An equal triple does not prove one message.** SMN Argentina gives one triple to different warnings of a batch (rain
and wind), so copies merge only when they also agree by a signature. National CAP merges each set of equal copies, whatever else
carries their triple (`collapseEqualCapCopies`; test two equal copies beside a different text, in every order).
MeteoAlarm leaves a group with any disagreement whole (`collapseAgreeingCapCopies`). The filter judges what stays. National CAP's `capMessageSignature` compares what the
reader sees (event, headline, description, instruction, severity, urgency, certainty, language), the times, `status`,
`msgType`, `responseType`, and whether the copy has a drawn area: a copy with none is a country-level warning, and
merged into a mapped one it no longer reaches a point outside the rings ([G8]). **Every field the active filter reads
is either compared by the signature or joined by the merge**, never neither: `references` are joined
(`mergeCapCopies`), and `responseType` is compared, because without it an all-clear copy hides a live one.
For national CAP, a reference that fits records of different text retires none of them (`textOf` in
`filterCapLifecycle`; count texts, not records, so raw copies and the merged list agree). Never pass `textOf` for
MeteoAlarm: one of its messages gives many entries with different text, and a real `Cancel` must end them all.
**A publisher can name a message by the identifier of its other language edition** (TMD: the English edition leaves out
its own `-en`). Repair it with a setting of that feed (`referenceIdentifierSuffix`), as one more full triple beside the
published one. Never loosen the filter: it is shared, and a loose match hides a live warning. **An `Update` can be the
warning for the next period, sent early** (TMD: 33 and 83 minutes, once with a smaller area). A reference that we add
must wait for the update's `effective` time (`CapReference.from`), or a place reads an all-clear while the old warning
stands. Compare `sent` with `effective` before you let a new reference retire anything. A new `CapReference` field that the filter reads
must be in the `mergeCapCopies` key, and a time that can end a warning needs a full stamp: `Date` reads `0` as a year. MeteoAlarm's render drops a record by its
disposition (`isMeteoAlarmNonWarning`: green, or an `AllClear` that proves its end, [G240], [G371]; national CAP has a count in place of a listing, [G371]), so MeteoAlarm passes its own signature,
`meteoAlarmCopySignature`: the shared fields (`capLifecycleBaseFields`) plus that disposition, not the raw
`responseType`, and the level (`colour`, `severity`) and the `event` (2026-12-25), so a yellow copy no longer hides an orange one. A green copy and a yellow copy of one message then stay apart (a merge kept the first copy's colour,
and a green-first pair read as ✅), and two yellow copies that differ only in `Prepare` against `None` still merge
(diff-review `codex-B1`, `codex-M1`). A first-wins merge of copies that disagree carries
one copy's expiry, so an expired first copy hides an active second one, which is a fabricated all-clear.

**Why:** identifiers are not unique across issuers, and some feeds keep one identifier along an `Update` chain. The old
bare-identifier rule let one issuer's `Cancel` retire another issuer's live warning, and an `Update` that kept its
identifier retired itself; both read as a false all-clear on contract output. Two copies of one self-referencing
`Update` retired each other under object-identity self-exclusion alone, and a candidate count over raw copies
disagreed between national CAP's raw-copy and merged-view calls.

**Verify:** `tests/unit/cap-reference-identity.test.ts` (C1, C2, C5, C13, C14);
`tests/unit/meteoalarm-duplicate-collapse.test.ts` rows 3-4 (a shared identifier with a different `sender` or `sent`, a
missing part, and a numeric `sent` all stay two warnings); `tests/unit/cap-agreeing-collapse.test.ts` (per-field
disagreement, including a reordered `responseType`, keeps a group apart); `tests/unit/national-cap-copy-lifecycle.test.ts`
(an expired, cancelling or all-clear copy no longer hides a live one through national CAP);
`tests/unit/cap-message-copies.test.ts` and `tests/unit/national-cap-shared-identity.test.ts` (one triple, different text);
`tests/unit/cap-reference-suffix.test.ts` and `tests/unit/national-cap-thailand-update.test.ts` (the missing ending);
`tests/unit/meteoalarm-copies-level.test.ts` (MeteoAlarm copies with another level or event stay apart).

**Evidence:** 2026-12-08, cap-reference-identity T1 (`cb5f8680`), T2 (`6b6d87ca`), T3 (`cc89feed`); review findings
`codex-R1`, `codex-R4`. Four lock fixtures sent placeholder triples and were edited on Dan's D-A option 1.
2026-12-09, meteoalarm-duplicate-collapse T1 (`4c4e8dde`): the Danish MeteoAlarm feed listed 35 messages twice, each
copy under its own feed `uuid`, and `main` rendered 81 active warnings where the feed held 64; plan-review `codex-R1`
found the numeric-`sent` disagreement before the run. Diff-review `codex-B1` found the first-wins lifecycle merge; fixed in `efea35bb`.
2026-12-09, cap-copy-lifecycle-merge T1 (`20f91c66`) moved the agreeing collapse into `capActiveFilter.ts` and added
`referenceIdentities` and `responseType` to the signature; T2 (`8792253b`) replaced national CAP's first-wins merge
with it (ROADMAP row 279), and `polygonFetchList` skips a repeat linked polygon only for a group that will merge.
A residual cost, accepted (plan-review `codex-R1`, deferred): copies that disagree and both stay active take two record slots, so at a point with ten or more matched warnings the extra copy can push a distinct warning into the remainder line. That warning is still counted, never lost. National CAP no longer has this cost for copies that are equal in text and lifecycle (2026-12-20); only records that differ take a slot each.
2026-12-20, argentina-shared-identifiers T1 (`d5dd1560`), T2 (`baa652af`): on 20 December SMN gave one triple to a rain
warning and two wind warnings with equal lifecycle fields, and `main` showed "Lluvias" for all three areas. 92 storm
warnings were listed twice, apart only in `references` and a garbled `senderName`. Found by comparing the text of
every shared triple in saved documents; the lifecycle-only signature had looked complete.
2026-12-20, thailand-update-reference T1 (`def68c10`): all 6 references in 18 English TMD documents left out `-en`, and an
old warning stayed beside its replacement for up to 36 hours. A set keyed on `capIdentityKey` hid two mutations, because
every partial reference has the key `undefined`.
2026-12-20, T4 (`79c038b7`): the replay of T2 showed Hat Yai an all-clear 33 minutes early; Dan chose to wait for `effective`.
2026-12-25, alert-coverage-leftovers (`3fcf7a85`): MeteoAlarm compares level and event. No saved pair differs: 45 saved lists with 56,245 entries (some saved
twice) hold 43 pairs, 35 Danish and 8 Austrian, and give the same result before and after.

**A bare or partial reference never ends a message sent later than its own** (2026-12-24, alert-safety-leftovers-2): it does not say which version it means. Two
`Update`s that name each other with equal or unreadable times end neither. A full triple keeps its rule. (`canEndByIdentifier`, `src/utils/capActiveFilter.ts`;
`npx vitest run tests/unit/cap-lifecycle-partial-reference.test.ts`.)

**An `Update` does not end a message that expires at or before the `Update` begins** (2026-12-27; `onset`, else `effective`; `endsBeforeStartOf`,
`src/utils/capActiveFilter.ts`). Tanzania, Bahrain, Madagascar, Libya and Thailand send the next period's warning as an `Update`, hours early. When one of the two times
names no certain moment, the `Update` ends the message at once. Replay of 7,609 national records: 0 lost, 19 kept longer. `CapReference.from` is still needed for a
reference that a feed setting adds, where the periods overlap. Verify: `tests/unit/cap-early-update.test.ts`, `tests/unit/national-cap-tanzania-early-update.test.ts`.

**Two answers of one call are compared by content, not by identifier alone** (2026-12-27, summary-speed, `3e5fad10`; `src/utils/unreadParts.ts`). Within one source, two
warnings are one only when the identifier and the content agree; between two sources the identifier decides. With the identifier alone, in a replay with made-up documents, a Dutch flood warning that
shared one with a wind warning was read and not shown. Verify: `tests/unit/alerts-unread-parts.test.ts`.

**Status:** active. Related: [G6] (the filter runs at read time over the unfiltered cache), [G77] (NWS cancellations
are a different path), [G159] (test through the ingestion seams).

---

## G240 — A MeteoAlarm green entry is the publisher's "no warning", and `responseType: None` is not

**Trigger:** deciding whether a MeteoAlarm (or other CAP) entry is a warning: counting, listing or summarising
active entries, or adding a filter on `awareness_level`, `responseType`, the event or the description.

**Rule:** an active MeteoAlarm entry whose awareness colour is `green` is the publisher's own statement that no
warning is in force (MeteoAlarm's four-colour scale: green = no particular awareness required). An entry whose
`responseType` includes `AllClear` says that the event is over, but **the word alone proves nothing** (corrected
2026-12-25, [G371]): it counts only when the entry also names an earlier message and its `expires` is not after its own
`sent`. `isMeteoAlarmNonWarning` (`src/services/meteoalarm.ts`) names both kinds, and the render never lists or counts
them. `responseType: ["None"]` is
**not** a no-warning signal: real yellow, orange and red warnings carry it. Entries with no `responseType` at all
exist (Israel's green placeholders). Read the structured fields only, never the identifier suffix
(`_NOWARNING`), the event or the description, in any language. The rule is positive-assertion-only: no colour or an
unknown colour stays a warning. Keep every entry in the service (the cache stays unfiltered, [G6]) and partition at
render, so the disclosure line has its count: `*N entries not listed: <publisher> marks them as no warning (green
on MeteoAlarm's scale) or as over.*`. A country with only such entries reads the ✅ verdict with that line.

**Why:** the handler headlined the raw length of the active list, so a feed of "no warning" statements rendered
as dozens of active warnings: Denmark's whole feed, and Serbia's 279 green entries above 26 real ones, which also
pushed real warnings into the remainder line. The brief proposed requiring `None` and green together; that misses
Israel's placeholders. Matching `_NOWARNING` or "no warnings" text covers one publisher in one language.

**Verify:** `tests/unit/meteoalarm-non-warning.test.ts` (the predicate and the `responseType` parse);
`tests/unit/alerts-meteoalarm-non-warning.test.ts` (headline, list, summary counts and the disclosure line through
the handler; a level-2 `None` and a red `None` still count; no level still counts).

**Evidence:** 2026-12-09, meteoalarm-no-warning-entries T1 (`9b8f2288`) and T2 (`814f5cb8`); ROADMAP row 280. The
design's probe of all 38 MeteoAlarm feeds found green (level 1) entries in 11: Denmark 89 (0 non-green), Serbia 279
(26), Hungary 98 (4), Italy 80 (15), Spain 51 (52), Israel 48 (1; no `responseType`), Croatia 48 (21), Bulgaria 18
(0), Ireland 7 (0), Estonia 7 (`AllClear`; 30), France 4 (`AllClear`; 6). T1's live pre-check the same day: every
level-1 `awareness_level` read `1; green; Minor` (729 entries in 11 feeds); level 2 yellow 761, 3 orange 53, 4 red 2.
`responseType: None` on real warnings: Poland 193, Switzerland 167, Slovakia 101, Serbia 26, Greece 17, Sweden 10,
Hungary 4. Germany carried one level-2 (yellow) `AllClear`. Iceland's feed was empty that day, so its habit was not seen:
a probe of one day does not show how a publisher uses a field.

**The first `awareness_level` wins** (2026-12-26): a change that renames or drops one can promote a later green.

**Status:** active. Lint candidate: no. Related: [G6] (filter at read time), [G8] (a trimmed list is never "none"),
[G239] (the copy signature reads `responseType`), [G371] (`AllClear` needs proof).

---

## G241 — A long-TTL cache keyed by a publisher's id must record which link the body came from

**Trigger:** caching a body fetched through a link, under a key built from an identifier the publisher chose (an index
GUID, a thread id, a stamp) and not from the link itself.

**Rule:** store the URL beside the body, and treat a read for another URL as a miss. Record and compare the
**effective** URL, the string that was sent (for national CAP, after `upgradeFeedLink`), and compare it exactly, with no
canonicalisation ([G145]). Resolve the link before the cache read. After a mismatch the old body is never a fallback: a
failed fetch takes its own disclosed outcome. Keep the URL in a wrapper around the record (`FetchedFrom`), so it never
becomes a field of what a caller receives ([G7]). Do not put the URL in the key: the withdrawn body then stays valid
beside the new one, and a link that flips back is answered from it. A cache keyed on the document's own filename
(JMA) has no such gap.

**Why:** the key says "this GUID and stamp", but the body is "this GUID and stamp, at that link". A feed that repaired a
link and kept both was answered from the old body for 24 hours. When that body was an expired alert, the lifecycle
filter dropped it, nothing was counted unavailable, and both alert tools rendered ✅ over a live warning.

**Verify:** `tests/unit/national-cap-document-url.test.ts` (rows 1-4 and 10-13 fail without the comparison; rows 6
and 13, the flip-backs, are the only ones that fail with the URL in the key, so each cache needs its own; rows 7-8 fail
when the raw link is compared or recorded);
`tests/unit/alerts-national-cap-repaired-link.test.ts` (both tools' rendered text).

**Evidence:** 2026-12-11, cap-document-url-identity T1 (`c48dc4dc`), T2 (`ad24fa63`); ROADMAP row 292. Found by the
cap-same-guid-discard diff review (`codex-B1`). Never seen live.

**Status:** active. Lint candidate: no. Related: [G5], [G6], [G7], [G145].

---

## G242 — A number with no readable unit is not a reading, and an undated observation is not a dated one

**Trigger:** reading a NOAA station observation (`/observations/latest` or the observation list) in a handler, or
adding a field to that render.

**Rule:** pass the body through `readableObservation` (`src/utils/observationCore.ts`) before any read, and add a new
field to its table: the unit-read table when the render uses `unitCode`, the value-read table when it does not. Never
default a missing or non-string unit. The unit defaults in the formatters disagree (metres per second for wind, while
NWS publishes `wmoUnit:km_h-1`; °C in one converter, °F in another), so "assume SI" prints a wind 3.6 times too strong.
Decide "has a time" with `isUsableObservationMember` only, never by whether a parse works: `2026-08-13T10:00:00` parses
and is not an instant ([G162]). Every reader of the time (age, sun, season, normals day) asks the same flag.

**Why:** a 200 body is not type-checked ([G197]), and a `.includes` on a numeric `unitCode` failed the whole call. A
context function given no date does not answer "unknown": `getFireWeatherContext` answers "Low", which is a claim, so
the render leaves the seasonal block out.

**Verify:** `tests/unit/current-conditions-observation-types.test.ts` rows 1, 2 and 17.

**Evidence:** 2026-12-11, `9bf703d0`, `5e0e4a87`; the fire-season claim was found by plan-review codex R3. Neither bad
shape has been seen live.

**Status:** active. Related: [G4], [G7], [G162], [G197]. Not lintable.

---

## G243 — A gridded product's fill value says "no value", never why, because the mask can move with the season

**Trigger:** rendering or documenting a masked cell of a gridded upstream (a raster, a WMS `GetFeatureInfo` answer, a
model grid) whose fill value you first saw over sea, desert or ice.

**Rule:** state only that the source publishes no value for the cell, and that this is not a low reading. Name a cause
in output, a comment or a doc only when the answer itself carries it. Before writing the sentence, probe inland points
in two seasons.

**Why:** Copernicus EFFIS answers `-9999` for open sea, and also for Trondheim, Jyväskylä, Davos and Bergen in
December, where the same cells hold a value in summer. The design's first copy said "open sea, desert or ice", which
would have been false for a city.

**Verify:** `npx vitest run --project live tests/live/effis-fire-danger.test.ts --reporter=verbose --silent=false`: the
Bay of Biscay row is `masked`. `tests/unit/effis-fire-danger.test.ts` pins the masked sentence, which gives no cause.

**Evidence:** 2026-12-12, effis-fire-danger: the impl plan's correction C2 to the design, and T5's live read
(Trondheim and Biscay both masked).

**Status:** active. Related: [G4], [G56]. Not lintable.

## G244 — A section timeout leaves the resolver's own logger active

**Trigger:** a section races work that calls a shared helper (`resolveCountryCode`) against a timer, returns on expiry
and lets the helper finish in the background.

**Rule:** name which layer writes each log line. In the late-rejection test, reject the parked helper after expiry,
drain the work, and count the section's lines apart from the helper's. Do not silence the helper to make "no second
line" true.

**Why:** the section's expiry flag suppresses only the section's own late warning. A helper that catches, logs and
returns a fallback never reads that flag, so an assertion of one log line in all fails for the right behaviour. A
parked helper that resolves, rather than rejects, never reaches that catch, so the row passes without testing it.

**Verify:** `npx vitest run tests/unit/german-gauge-section.test.ts`: the parked-lookup row expects one expiry info, no
section warn, and the resolver's one warning.

**Evidence:** 2026-12-12, germany-river-gauges: plan review codex R2; `d6dd3792`.

**Status:** active. Related: [G123], [G222]. Not lintable.

## G245 — A verbatim upstream reason printed where a value should be reads as a statement about the value

**Trigger:** rendering an upstream's own notice, comment or status text in place of a reading the server withholds.

**Rule:** say in the server's words that the reading is missing because of the notice, then quote the notice. Read the
line live on a station whose notice is a standing note, not a fault, and compare it with the withheld value.

**Why:** at Diez Hafen the discharge comment is "Darstellung erst ab 20,0 m³/s" (shown only from 20.0 m³/s). Printed as
`not shown — operator notice: "…"`, it told a German reader that the flow was below 20 while the feed held 49.6. Every
unit test passed, because the fixture notices were faults.

**Verify:** `grep -n "because the operator has put a notice" src/utils/pegelGauges.ts` finds the two forms.

**Evidence:** 2026-12-12, germany-river-gauges T6 live read; `488a0166`.

**Status:** active. Related: [G11], [G203]. Not lintable.

---

## G246 — Two time columns in one feed can disagree by a fixed offset, and the one that looks like metadata may be the wrong one

**Trigger:** reading an observation time from a feed that publishes more than one time field, or any time labelled `Z`
whose writer you have not checked.

**Rule:** compare the column you will read with a second publisher of the same readings over many rows, and look for the
shift with the smallest error. Then never read the other column, and keep it in the fixture so a test fails if it is read.

**Why:** the AODN wave buoy layer carries `TIME` and `time_end`, both stamped `Z`. `time_end` is exactly 11 hours behind at
all 78 sites. Read the wrong way round, a 12-hour-old wave height would look like a fresh one. One agreeing pair proves
nothing, because wave heights change slowly: the offset showed only as a minimum over about 320 readings per buoy.

**Verify:** `grep -n "time_end" src/utils/imosBuoys.ts` finds only the comment that says it is never read.

**Evidence:** 2026-12-12, pacific-marine-observations design probe: 7 Queensland buoys against the state's own CSV match at
0 h (mean error 0.005 m; 0.02 m or more at 1 h); `009f166b`.

**Status:** active. Related: [G72], [G162]. Not lintable.

---

## G247 — Moving the query point can put every positive-control station out of range, and two empty outputs then compare equal

**Trigger:** a before/after comparison that runs one station fixture at several query points, where the code picks stations
by distance.

**Rule:** build the positive-control stations at each query point, and assert the headings they must render before comparing
the two outputs. A label such as "every part shown" is a claim the test has to check.

**Why:** the "every NOAA part shown" rows used stations beside Sydney but queried Auckland, Boston and Alice Springs. Both
sides printed one coverage line, so the rows passed without comparing a single populated part.

**Verify:** drop one populated block on the path under test; the test must fail at every point, not only at the fixture's own.

**Evidence:** 2026-12-12, pacific-marine-observations diff review (codex M1): that mutation left 13 marine test files green;
fixed in `bfffe57a`.

**Status:** active. Related: [G10], [G54]. Not lintable.

---

## G248 — A burst limit counts one cold answer's parallel requests, so the limit decides how many parts an answer may have

**Trigger:** one section that fetches several files of the same keyless upstream at once, when the upstream publishes a
limit per few seconds rather than per day.

**Rule:** count the requests of one cold answer against the burst limit before choosing the parts, and leave room for a
second process. Space live tests, probes and hand requests by more than the limit's window, and treat them as one budget.

**Why:** data.gov.sg documents 6 keyless requests in 10 seconds for this API family. With both wind files the Singapore
section would use all 6 on one cold answer. With 4, two are left, so a lone probe fits but a second server starting in the
same 10 seconds can still lose lines. The cache does not help: the burst is the first call of each process.

**Verify:** `grep -c "read: (service)" src/handlers/singaporeSection.ts` prints 4, one per file.

**Evidence:** 2026-12-12, singapore-station-weather design, from the published limit. No 429 was
seen in 20 cold starts about 15 s or more apart, and the limit itself was not tested; `1d5c902b`.

**Another address can have an allowance of its own** (2026-12-27, singapore-two-hours): the older `api.data.gov.sg/v1` was asked together with the six v2 files, twice, and
all 14 requests got a 200. The two-hour forecast is read there, so it takes no place from the six files. There is no fallback to v2: it would bring the fault back.

**Status:** active. Related: [G20], [G194]. Not lintable.

---

## G249 — A `budgetSpent` callback runs only inside a tool budget, so a service's ordinary tests never reach it

**Trigger:** a new service that joins its pulls through `sharedPull`.

**Rule:** add a row for it to `SITES` in `tests/unit/shared-pull-sites-feeds.test.ts`. The two cases there cover a budget
spent at entry and one that ends while the pull is in flight.

**Why:** the wiring test checks that the map is joined through `sharedPull`, not what the callback does. With no budget in
scope the callback is skipped, so a wrong text, or an error not marked as logged, passes every other test.

**A raw test adapter removes the request deadline (2026-12-25).** `client.defaults.adapter = stub` replaces `withRequestDeadline()`, so a hanging
request never times out in the test. Wrap the stub: `withRequestDeadline(stub)`. The stub must also settle on `signal`; else an aborted shared
pull never ends in the test, and later callers join it.

**Verify:** replace the callback in `src/services/neaSingapore.ts` with one that throws a sentinel; both `nea getWbgt`
cases must fail.

**Evidence:** 2026-12-12, singapore-station-weather diff review (gemini M1): that mutation left four test files green.

**Status:** active. Related: [G185], [G195]. Not lintable.

---

## G250 — The Claude Desktop bundle is attached by a `release` event, which a release made with an Actions token never sends

**Trigger:** moving `gh release create` into a workflow, changing `bundle.yml`, or a release with no `weather-mcp.mcpb`.

**Rule:** create the GitHub release as a person, or start the bundle by hand with `gh workflow run bundle.yml -f tag=vX.Y.Z`.
After every release check that the file is attached: `gh release view vX.Y.Z --json assets`.

**Why:** GitHub starts no workflow for an event caused by a job's own `GITHUB_TOKEN`, except `workflow_dispatch` and
`repository_dispatch`. Nothing goes red: the release looks complete and the README's download link answers 404. A re-run can
also remove a good file: `gh release upload --clobber` deletes the old asset before it uploads the new one.

**Verify:** `grep -c "gh release create" .github/workflows/*.yml` gives 0 for every file.

**Evidence:** 2026-12-12, mcpb-bundle. From GitHub's documentation and `gh release upload --help`, not from a failed run.

**Status:** active. Related: [G98]. Lint candidate: the Verify line.

---

## G251 — An identity token in any job of `publish.yml` is a right to publish to npm

**Trigger:** adding a job or a step to `.github/workflows/publish.yml`, or giving one `id-token: write` (signing, attestation, a cloud login).

**Rule:** only `publish-npm` and `attest-image` hold `id-token: write`. A job that runs third-party actions or a build never does. `attest-image` runs one pinned GitHub action and no script: pass it what it needs as a job output, and do not add a step.

**Why:** npm's trusted publisher is bound to the repository and the workflow **file**, not to a job. Any job in the file that can ask for an identity token can exchange it for npm publish rights, so a compromised build action there could publish the package.

**Verify:** `npx vitest run tests/unit/publish-workflow.test.ts`: the permissions test fails when a third token appears.

**Extended 2026-12-24** (publish-job-split). `publish-npm` has no checkout and runs no build: it takes the file that `build` packed and checks its hash, name and version. Add no step to it that runs project or third-party code. In a test that locks a workflow by step title, a step without a name of its own takes its title from `with.name`.

**Evidence:** plan-docker-image D6, 2026-12-12 (`e71b2fc8`). Related: [G39].

**Status:** active; locked by the test above.

## G252 — Podman refuses `rm -f a b` when one container uses the other's network, and a hidden error leaves it running

**Trigger:** a script that removes containers in a trap, or that shares a network with `--network container:<name>`, when it must also work with Podman.

**Rule:** remove one container per call, the dependent one first. After a change to the cleanup, list what is left under **both** engines; a passing run proves nothing about it.

**Why:** Docker removes both in one call, in any order. Podman 6.2.0 checks the dependency for the whole call and refuses the network's owner ("has dependent containers which must be removed before it"), even when both names are given newest first. With `>/dev/null 2>&1 || true` the script still exits 0.

**Verify:** run `scripts/smoke-image.sh` with `CONTAINER_ENGINE` set to Podman, then `podman ps -a --filter name=weather-mcp-smoke` prints no container.

**Evidence:** 4 runs of 4 left the issuer container running, 2026-12-12; fixed in `d5b68799`.

**Status:** active. `tests/integration/smoke-image.test.ts` locks the one-per-call form. Related: [G37].

## G253 — A job that decides "am I the newest?" before a long build can be overtaken before it pushes

**Trigger:** a release job that chooses a moving tag (`latest`) and pushes it in a later step.

**Rule:** serialise the whole job with one fixed `concurrency` group and `cancel-in-progress: false`, so the choice and the push cannot interleave. Never put the tag in the group name: that serialises nothing.

**Why:** two releases can overlap (this repo has pushed release tags 12 minutes apart). Each reads the tag list, the newer pushes `latest`, then the older pushes it again. Limit: GitHub keeps one waiting job per group, so a third release cancels the waiting one, and that version needs its job re-run.

**Verify:** `npx vitest run tests/unit/publish-workflow.test.ts`.

**Evidence:** docker-image diff review codex-R1, 2026-12-12; found by reading, never observed.

**Status:** active; locked by the test above. Related: [G20].

## G254 — A filter that drops whole lines hides a second hit on the same line

**Trigger:** `grep PATTERN | grep -v ALLOWED` over text where one line can hold both a bad match and an allowed one.

**Rule:** print each match on its own (`grep -o`) and filter the match, anchored at both ends.

**Why:** a bind mount puts a host path and `/home/node/` on one line. The line filter saw the allowed path and dropped the private one with it.

**Verify:** stage a line that holds a made-up account's home path and `/home/node/`; `./scripts/check-doc-versions.sh` names it. Remove the line.

**Evidence:** docker-image diff review codex-R2, 2026-12-12; reproduced, nothing had leaked.

**Status:** active. Related: [G47].

## G255 — On a host that many publishers share, the host name does not say whose empty list it is

**Trigger:** adding a national CAP feed served from a shared bucket or alert hub (`cap-sources.s3.amazonaws.com`, any
"alert hub" host), or any feed whose quiet answer is believed because a link in it names the right host.

**Rule:** set `checkQuietLinkPath: true` and give `allowedPathPrefixes` the publisher's own folder, with its closing `/`.
Do not turn the path check on for a feed with its own host: MetService's quiet channel links to its home page, so a path
rule would turn its honest empty list into an error.

**Why:** the quiet-envelope check compared the channel link's host only. Two publishers in one bucket pass each other's
check, so an empty list of one, served at the other's address, would read "no active warnings nationwide".

**Verify:** in `tests/unit/national-cap-sb-tc-feeds.test.ts`, drop `checkQuietLinkPath` from a row: both sibling-link rows
go red.

**Evidence:** 2026-12-12, international-cap-expansion plan review (codex-R1), `68351384` and `5ea4873c`.

**Status:** active. Related: [G4], [G8].

---

## G256 — A publisher's drawn area can leave out places that its own warning names

**Trigger:** adding an alert feed with inline polygons, and choosing between `polygonSource: 'inline'` and `'none'`.

**Rule:** before you trust a polygon to exclude a point, read the feed's history and test the polygons against the towns
that the warning texts name. If named towns fall outside, use `'none'` and list at country level. The fail line: a
warning names a unit as a whole, and a town in that unit is more than 5 km outside the rings, in more than one tested
document in ten. One pattern is not this fault: a place list made from the drawn area (Brazil, Argentina, some New
Zealand watches). There the area is the more exact statement. Leave out closing messages (`AllClear`) when you count:
the server never lists them.

**Why:** a point outside a complete ring set gets a ✅. With a careless drawing, that is a false all-clear for a place the
warning names.

**Verify:** `get_alerts` at Providenciales while a warning is in force: it is listed at country level.

**Evidence:** 2026-12-12 probe: Providenciales was inside 2 of 36 drawn Turks and Caicos areas, 34 of them named for the 2026-12-29, Algeria: 62 of 63 towns inside, one 0.5 km outside in two bulletins, so `'none'`; the list was also rewritten between its usual times (06:16Z). Algeria's three language blocks had one end in all 16 documents; `countLongerTranslation` is the guard for the day one differs.
whole territory; 28 of 260 Solomon Islands documents left out a capital of a province that they name. 2026-12-14, the
Philippines: 47 of 62 archived documents fail, with 260 of 3,567 town tests more than 5 km outside (Vigan 9.4 km,
Romblon 14.8 km, Cuyo 145 km). PAGASA draws each province with one fixed outline of 4 to 59 points. Without the
`AllClear` messages it is 34 of 44.

**Status:** active. All nine feeds that read polygons were measured on 2026-12-14. PH fails and now has `'none'`. TH,
CO, NZ, ID, SA and BR pass. AR passes on the 7 documents that name an area; 113 name none and cannot be tested. MX names
states and draws parts of them; a roadmap row has the numbers. Measure again when a feed changes its source. 2026-12-16:
BW (6 of 13), BZ, MG and NG (130 of 189) fail and have `'none'`. Also 2026-12-16, counting only
warnings for the whole country: EC (121 of 145), PY (100 of 104) and CR (53 of 110) fail. PA (3 of 56) is
under the fail line and still has `'none'`, because the cost of one miss is a false ✅. LY was not measured, and has `'none'`
for that reason. Related: [G217], [G255], [G279].
---

## G257 — A stubbed country-gated section stays silent when the probe passes raw coordinates and no country lookup

**Trigger:** driving a built handler with fake services to read a section that renders only for a country (Singapore,
the German gauges, the Canadian AQHI).

**Rule:** give the probe a `nominatimService` fake whose `reverseCountry` answers the country, as well as the section's own
service. Then read the section's heading in the output before you compare anything.

**Why:** raw coordinates carry no country, the section needs a positive country test, and its failure is silent by
design. Both builds then print nothing, and the two outputs match.

**Verify:** call `handleGetCurrentConditions` at 1.29, 103.85 with a NEA fake only: there is no Singapore section. Add the
`reverseCountry` fake: the section renders.

**Evidence:** 2026-12-13, observation-age-plural plan review (codex-R1); the gates are in
`src/handlers/singaporeSection.ts`, `germanGaugeSection.ts` and `aqhiSection.ts`.

**Status:** active. Related: G108, G166.

---

## G258 — A warm country cache can fake a "no lookup" count, and a place saved by coordinates has no country

**Trigger:** counting country lookups for a section that skips them when the location already carries a country
(saved or geocoded places), in a live drive or a dispatch test.

**Rule:** use a fresh process, seed the scratch store with an entry that has `country_code`, and make the saved alias the
first call. Then call the same point by raw coordinates and expect one lookup, as the control.

**Why:** a place saved from `latitude` and `longitude` stores no `country_code`, so its alias still needs the lookup. And
once any call has looked the point up, the cached country makes the next count zero, whether or not the skip works.

**Verify:** `grep -n 'country_code' src/handlers/savedLocationsHandler.ts src/utils/locationResolver.ts`.

**Evidence:** 2026-12-13, canada-swob-observations plan triage (codex-R4). In the T5 live drive, saved Blaine with `US`
gave 0 station requests and 0 lookups, then raw Blaine gave 1 and 1. 2026-12-16, international-station-history (codex-R4): the
same is true of a national list. Once one town has read it, the next town's "cold" count is short by that request, so each
cold count needs its own process.

**Status:** active. Related: G257.

---

## G259 — A test that pins a local time pins the Node build's time zone data, and CI runs a newer build

**Trigger:** writing an expected string with a local hour or a zone abbreviation, above all for Alberta, British Columbia
or the Northwest Territories, whose rules changed in 2026.

**Rule:** pin the text in a zone with fixed rules (`America/Regina`, `UTC`). Where the code picks the zone from a
coordinate, build the expected hour and label with Luxon from the same instant. Before a release with new time text, run
the suite once under the newest Node of the line, not only under the local one.

**Why:** Node carries its own time zone data. Node 22.23.2 has 2026a, where Banff is `MST` (UTC-7) in December. Node
22.23.5 has 2026e, where it is UTC-6 and ICU prints `MDT`. Both are the same major version, so a green local gate says
nothing. The product is right either way: it prints what its Node knows.

**Verify:** `node -p process.versions.tz`; compare it with the `node:` line of the CI log.

**Evidence:** 2026-12-13, v1.81.0: 15 tests failed in `publish.yml` after the tag and the release page existed, so npm
stayed at 1.80.5. Local gate green on 22.23.2.

**Status:** active. Related: G75, G176.

---

## G260 — With no failure cached, every call in a slow minute asks again, and a small request limit turns one timeout into a row of 429s

**Trigger:** adding a keyless source whose limit is a few requests a minute, or writing a probe driver that spaces only its
cold reads.

**Rule:** count the requests of the failure case too, not only of the cached one. A driver pauses after any answer that has
no section, because the next call is a new request. Say in the docs that calls in a row can keep the section absent, and
how long to wait.

**Why:** a failure is never written to the cache, so the single national file is asked for again on every call until one
succeeds. That is right for one slow read. At 4 requests a minute, four calls in a row use the limit, and the 429s that
follow are failures too. The answers stay correct and the section is only left out, so no test or `isError` shows it.

**Evidence:** 2026-12-14 03:00Z, malaysia-district-forecast T6 (`d0b579dc`): one read passed the 6 s cap, then 11 calls in
a row had no section (4 timeouts, 7 answers of 429). With a 22 s pause after a failed read it did not recur.

**Status:** active. Related: G169, G213, G234, G248.

---

## G261 — A "never rejects" section still rejects from its routing steps, and `!== undefined && !== ''` lets `null` through

**Trigger:** writing or copying a garnish section whose early exits run before its `catch`, or testing an optional field of
a third-party answer before a string call.

**Rule:** a step outside the catch must not be able to throw. Test a country code with `typeof code === 'string'`, not with
`!== undefined`. Fix the value where it enters too: a geocoder field is kept only when it has the declared type. Give each
such section a test row with `null`.

**Why:** the type says `string | undefined`, so the compiler accepts `.toLowerCase()`. The geocoder's answer is untyped JSON
and can hold an explicit `null`. The rejection then fails the whole tool call, not the section.

**Evidence:** 2026-12-14, diff-review codex B1 on malaysia-district-forecast, fixed `c12b0a02`. Copied from
`swobSection.ts`, which was released with it in v1.81.1.

**Status:** active. Related: G4, G24, G257.

---

## G262 — A value that is dropped at render has already counted as something to show

**Trigger:** a section that asks "is there anything to show?" before a lookup, while a range or order check on the values
sits in the formatter.

**Rule:** decide that a value is unusable in the parser, so that the "anything to show" test and the render read the same row.

**Why:** the check in the formatter runs last. A day whose only content is an impossible temperature pair passes the test,
pays for a country lookup and renders as a row of dashes.

**Evidence:** 2026-12-14, diff-review codex B2 on malaysia-district-forecast, fixed `c12b0a02`.

**Status:** active. Related: G4, G257.

---

## G263 — A service can publish a URL that another module fetches

**Trigger:** building an upstream inventory, or checking coverage by service file, product or host.

**Rule:** trace each product from its first request through its last, including a URL that a service returns to a handler.
Keep every requested host on the product. Leave out rewritten aliases and links that only credit a source. Check each
product's hosts, as well as the union of all hosts.

**Why:** a host can be required and never appear at a request site in the service. If another product uses the same host,
a check on the union hides the missing one.

**Evidence:** 2026-12-14, at `01da5d72`: `src/services/rainviewer.ts:90-114,202` reads metadata and builds tile URLs, and
`src/handlers/weatherImageryHandler.ts:213-225` fetches the tiles. `src/services/usdm.ts` and `src/services/geocoding.ts`
use one Census host for two purposes.

**Status:** active. Related: [G105], [G218].

---

## G264 — A socket blocker under the `tsx` command fires on a script that makes no request

**Trigger:** a test that proves a TypeScript or `.mjs` script works offline by blocking `net.Socket.prototype.connect`.

**Rule:** start the script with `node --import tsx --import <blocker> script`, never with the `tsx` command. Give the test
a control that makes a real connection attempt and sees the blocker's own code. Do not use port 9 in the control.

**Why:** the `tsx` command opens a socket to its own child process, so the blocker fails a script that sends nothing.
`fetch` refuses port 9 before it opens a socket, so a control on that port fails whether or not the blocker works.

The blocker must also leave a mark that the caller cannot catch, such as a line on stderr. The services swallow network
errors by design, so a script that tries the network and swallows the failure exits 0.

**Evidence:** 2026-12-14, weather-source-registry, `tests/integration/source-commands.test.ts`, on Node 22.23. The swallowed attempt: diff-review codex R5.

**Status:** active. Related: [G41].

---

## G265 — A validator cannot report a bad reference that throws while the data module loads

**Trigger:** a table of definitions, built when its module loads, that looks up a key in another table and reads its fields.

**Rule:** look the key up by own key, and give the record empty values when it is missing. Let the validator name the
problem. Test it through the function that builds the record, not with a record made by hand.

**Why:** the throw happens at import, before the validator runs. The contributor gets a stack trace, and every other
problem stays hidden. A test that starts from a finished record cannot see this.

**Evidence:** 2026-12-14, weather-source-registry, diff-review codex R1. `feedCode: 'zz'` in `src/sources/products.ts`
gave a `TypeError` in place of the list of problems.

**Status:** active. Related: [G117].

---

## G266 — A proxy's refusal looks like an answer from the source

**Trigger:** reading a provider's health, a rate limit or a retry rule from the HTTP status of an `https:` request that
went through `withRequestDeadline`.

**Rule:** before you credit the host with an answer, check for a refused tunnel: an `https:` request, a socket that is not
encrypted, and the status message `Proxy refused CONNECT`. Count the request, and drop its status and `Retry-After`.

**Why:** `src/utils/proxyTunnel.ts` replays a proxy's 4xx or 5xx on the original request, and that request still names the
provider's host. A proxy that wants a login then reads as every provider refusing, and a proxy's 429 as every provider
throttling.

**Evidence:** 2026-12-14, weather-source-probes, plan-review codex R1. The rows with a refusing proxy in
`tests/integration/source-probe-observe.test.ts` and `source-probe-run.test.ts`. 2026-12-16, international-station-history
(codex-R1): a service that caches a 404 as "no such file" must make this test first, or a proxy's 404 is kept for days.
`isRefusedTunnel` in `src/utils/circuitBreaker.ts` is the shared test; see `src/services/smhi.ts`.

**Status:** active. Related: [G119].

---

## G267 — Node's HTTP client channels do not fire when their names say

**Trigger:** subscribing to `http.client.*` through `diagnostics_channel`.

**Rule:** count a request at its first event of any kind, by object identity. Read `http.client.response.finish` as "the
headers arrived", not as "the body is complete". Remember the requests already counted, because a late error can arrive
after the next observation starts. Do not use `http.client.request.created`: Node 22.7, the oldest supported version, does
not have it.

**Why:** a socket that fails at once, or a tunnel that fails, gives only `http.client.request.error`, with no
`request.start`. A body that stalls or breaks off still shows status 200.

**Evidence:** 2026-12-14, weather-source-probes, `scripts/sources/probe/observe.ts`. Counting only `start` turns 8 tests
red.

**Status:** active. Related: [G114].

---

## G268 — A fake or a tracer can turn a successful null body into a failed request

**Trigger:** copying a service fake, or wrapping a service method to trace it, where the caller treats a malformed answer
differently from a failed request.

**Rule:** give a failure its own sentinel (`undefined`, or a named value), and resolve every supplied body unchanged,
`null` included. In trace code read every field with `?.`, so that logging cannot change which path runs.

**Why:** `return latest ? resolve : reject` sends a `null` body down the failure path. The test for the malformed body
then repeats the failed-request test and stays green. A tracer that reads `r.features` throws on `null` with the same
effect, on both builds at once, so the two still agree.

**Verify:** give a `null` latest body, then a failed request. Only the first trace holds the observation-list read.

**Evidence:** 2026-12-15, station-walk-distance (`23ecb01e`): the fake in `noaa-empty-core-station-walk.test.ts` against
the one in `noaa-substitute-distance.test.ts`, case 5.

**Status:** active. Related: [G95], [G197], [G226].

---

## G269 — A test station due north of the request cannot show a lost or wrong longitude

**Trigger:** building station or place fixtures for a distance check.

**Rule:** give at least one fixture a different longitude at the same latitude, and write its distance as a literal.

**Why:** with every station on the requested meridian, code that ignores the station's longitude, or swaps in the
request's own, prints the same distance and the suite stays green.

**Evidence:** 2026-12-15, station-walk-distance diff review `codex-R2`: a wrong longitude passed all 32 cases of
`tests/unit/noaa-substitute-distance.test.ts` until case 16, a station due east.

**Status:** active. Related: [G268].

---

## G270 — A station section starts before the provider is known, so a NOAA answer can also ask a Canadian source

**Trigger:** counting requests to, or writing a test for, a source behind a `get_current_conditions` section.

**Rule:** treat every point in the section's request box as a caller, whoever answers the main report. Use Seattle (in the
Canadian box) and Denver (outside it) as the two US controls.

**Why:** `buildSwobSection` is called before the provider branch, so that it runs beside the main report. Its country test
comes after the answer. A US point in the box therefore sends one request that no reader ever sees.

**Evidence:** 2026-12-15, weather-source-resilience: the plan said that the NOAA path never asks the source
(`codex-R2`); the first test of it then refused NOAA for Seattle and passed for the wrong reason (`6150ec0a`).

**Status:** active. Related: [G53], [G99].

---

## G271 — A fake clock on `Date` alone never ends a rest, a budget or a spacer wait

**Trigger:** a test that moves time past a `RequestSpacer` wait, a tool budget or a circuit breaker's rest.

**Rule:** move `performance.now` with a spy, or fake it by name. `vi.useFakeTimers({ toFake: ['Date'] })` moves only the
clock that ages a reading.

**Why:** these modules read the monotonic clock on purpose, and a section test fakes `Date` only. The rest then never ends,
and "no request was sent" passes for the wrong reason.

**Evidence:** 2026-12-15, weather-source-resilience, `tests/unit/eccc-swob-breaker.test.ts`.

**Status:** active. Related: [G155].

---

## G272 — A date that does not exist can match the HTTP form, and `Date.parse` rolls it into another day

**Trigger:** reading a date header or any upstream date that decides how long something waits.

**Rule:** after the form test, accept the date only when it prints back as the same text (`toUTCString`).

**Why:** V8 reads `31 Feb` as a day in March and hour 24 as the next midnight. The result is a finite, later time, so no
`NaN` check sees it. A test row with `99:99:99` proves nothing, because V8 refuses that one by itself.

**Evidence:** 2026-12-15, weather-source-resilience diff review `codex-B1`: such a `Retry-After` rested a source for 10
minutes in place of 60 seconds.

**ISO stamps with an offset (2026-12-16, impossible-observation-dates, `77f8e5b1`, `c94da608`).** The `toUTCString` round trip
fits HTTP dates only; it would refuse every ISO stamp that has an offset or a fraction. The three station readers
(`swobReadings.ts`, `pegelGauges.ts`, `singaporeReadings.ts`) keep their shape test and then ask Luxon:
`DateTime.fromISO(value, { setZone: true }).isValid`. Two limits:

- Luxon accepts `T24:00:00` as the next midnight, which is valid ISO 8601.
- It refuses a real stamp whose fraction has about 17 or more nines, or more than 30 digits. No source sends one. Checking
  only `value.slice(0, 10)` avoids it. If one does, change all three readers together.

**A test of the outcome needs a clock near the rolled date.** `2026-02-30` under a December clock is too old with or without
the guard, so the test passes on both. Use `2026-11-31` with a clock on 1 December, and watch it go red with the guard removed.

**Also:** two parsers can accept one string and disagree on what it holds. Luxon reads `12` and `12:30:00` as times of today; V8 reads `12` as December 2001. To print a year, test that the text starts with one (2026-12-22, small-river-faults, `codex-B1`).

**Status:** active. Related: [G162].

---

## G273 — A captured index can equal one of its own sub-indices in every fixture, so no capture proves which one is read

**Trigger:** parsing an index that its file publishes beside the parts it is made from (PSI, AQI).

**Rule:** change a clone so the index and the part differ, then assert the index. Also delete only the index and expect a
refusal.

**Why:** an index of this kind is the highest of its parts. When one pollutant dominates, the two groups hold the same
numbers, and a parser that reads the wrong group passes every test built on real captures.

**Evidence:** 2026-12-16, Singapore air quality diff review `codex-M1`: `psi_twenty_four_hourly` equalled `pm25_sub_index`
in all 25 captured items, and 194 tests passed with the wrong group preferred.

**Status:** active. Related: [G10].

---

## G274 — A rule for when a value is due can hide a value that is already published

**Trigger:** a section that leaves out the newest day or hour until a fixed time, so that a late feed does not fail a
coverage test.

**Rule:** use the fixed time only to decide what counts against coverage. Read and show every value that the feed already
has.

**Why:** with one cutoff for both, the row reads `no value` while the file that was just read holds the number. The reader
takes that for a gap in the record.

**Evidence:** 2026-12-16, international-station-history T6, commit `63d7d9d8`. At 07:08 UTC the Stockholm row read
`no value`, and SMHI's file held 2.6 mm. The test is "before 08:00 UTC, shows the precipitation of yesterday when the file
already has it" in `tests/unit/smhi-section.test.ts`.

**Status:** active. Related: G262.

---

## G275 — A reader that drops unknown fields also accepts bad text in a known field that it does not use

**Trigger:** a file from another place is read with `readReport` (`scripts/sources/history/schema.ts`), or with any reader
that keeps only the fields it needs.

**Rule:** "the reader is strict" holds for the fields it keeps. When a command promises to refuse a bad file, check every
field of the shape, with `fieldsOf(…, 'refuse')`, as `scripts/sources/incidents/second.ts` does.

**Why:** the dropped field is safe for the output, but the file is not what the command says it checked. A report with text
in `httpStatus` was read as good.

**Evidence:** 2026-12-16, weather-source-incidents plan review R1, commit `b76c4b3b`. With the plain reader, the cases for
`httpStatus`, `retryAfterSeconds` and `requests`, among others, in `tests/unit/source-incidents-command.test.ts` fail.

**Status:** active.

---

## G276 — A TLS socket over a connected TCP socket fails at random when an `http` request gets it

**Trigger:** an `Agent.createConnection` that returns a socket it made itself (a CONNECT tunnel, an upgrade), or `tls.connect({ socket })`
with a live `net.Socket` in it. Also a `socket hang up` that starts with a new Node version.

**Rule:** put a `Duplex` between the two, as `TunnelStream` in `src/utils/proxyTunnel.ts` does. The wrapper must:

- set `allowHalfOpen = true` on the inner socket. Without it, the origin's end makes that socket end and close itself, and the close
  cuts off a body that is still in the buffer;
- forward the same error object, or the code is lost (G138);
- destroy the inner socket in `_destroy`, or the deadline leaks it;
- set TCP keep-alive on the inner socket itself. A call on the outer one does nothing, and raises nothing.

**Why:** Node 22.24.0, 24.24.0 and 26.15.0 look for unread bytes on a new socket's descriptor before they send the request, and fail it with
`ECONNRESET` if there are any (nodejs/node#68144). The origin's handshake bytes count. A wrapped socket has no descriptor. Waiting for
`secureConnect` is not a fix: a server that sends its session ticket in a separate read failed 27 of 300 that way.

**Tests that prove nothing here:** the full suite was green on 22.24.0 with the fault in place; only one CPU, or a forced pause after the
hand-over, shows it. And a body test that reads at once misses the cut body: read 300 ms late, from an origin that closes.

**Verify:** on Node 22.24.0 or later, pass the raw socket to `tls.connect` in `proxyTunnel.ts`.
`tests/integration/proxy-tunnel-pending-read.test.ts` rows 1 and 2 go red. On any Node, drop the `allowHalfOpen` line: row 6 goes red.

**Evidence:** 2026-12-16, node-pending-read-proxy-tunnel: `f41f94c6`, `b5e4cb89`. CI went red on an unrelated merge when the runner moved from
22.23.5 to 22.24.0.

**Status:** active. Related: [G138], [G150], [G266].

---

## G277 — An expiry rule hides a new warning that its publisher sent with old dates

**Trigger:** adding an alert feed, or any code that drops a warning because its `expires` has passed.

**Rule:** read the feed's history and count the documents whose `expires` is at or before their own `sent`. If any is a real warning, set
`discloseImpossibleExpiry`, or leave the feed out when there are many. Do not show the warning with its expiry removed: its onset is wrong too.
First check that the hidden message was **new**. A publisher that sends a batch again can include a period that has just ended (`onset` equal to `sent`,
and the rest of the batch in force). Nothing was hidden there, and the setting would take the ✅ from the whole country for 24 hours.

**Why:** a forecaster copies the last message and forgets the dates. The message is dead when it arrives, the filter drops it, and the answer
is a ✅ until the correct one follows.

**Also check on a shared bucket:** the WMO register must name the exact feed URL (Pakistan's entry names none), and WMO's own warning site may read
a newer feed than the register does (Vanuatu).

**Verify:** `tests/unit/national-cap-impossible-expiry.test.ts`; make `unavailableAt` return the cached count and its first row goes red.

**Evidence:** 2026-12-16, cap-shared-bucket-first-six: 3 of 189 Nigerian documents, corrected after 7 minutes, 22 minutes and 10.6 hours; 37 of
434 from Vanuatu. Commit `b79c2c9c`. The same day, 1 of 301 from Tanzania and 87 of 182 from Guyana (both left out), and none in the
five feeds of CR, EC, PA, PY and LY. 2026-12-19, cap-impossible-expiry, the twelve older feeds: SB 2 of 636 and TH 1 of 38, all real
warnings (setting on, commit `c89052d0`); AR 3 of 184, an ended period sent again (off); TC 1 of 92, and that one a test (off); none in the samples of the
other eight (PH 88, ID 50, MX 252, BR 121, CO 24, SA 66, NZ 179, IN 100). 2026-12-21: TZ 2 of 580, one in each language, both real (on,
`3ca48567`); none in the 159 of QA and the 482 of BH. 2026-12-25, more-national-warnings: CM 1 of 128, real (on); none in the 30 of EG (on all the same, so that a first one is counted); the
Dominican Republic 3 in twelve months (not added, see G279).

**Two more faults of the same family, both left out for them (2026-12-25):** until 28 November 2026 Jordan wrote UTC times
with its local label, so a warning ended 3 hours early. Eswatini sent a new warning marked `responseType` `AllClear`,
which the filter read as no warning until `f6922601`; it now counts as not loaded ([G371]).

**Read `expires` against the text too.** In 4 of the 128 Cameroonian documents the text says "the next 24 hours" (or 12) and `expires` comes 6.6 to
9.5 hours after `sent`. The dates are possible, so no rule finds the fault, and the empty list after `expires` would be a false ✅. Search the history
for stated lengths ("next N hours", "prochaines N heures") and compare. Where some disagree, set `withholdAllClear`. The test drive found this, not the design.

**Status:** active. Related: [G4], [G239], [G256].

---

## G278 — A new national CAP feed moves feed counts in two suites, one of which never names the map

**Trigger:** adding or removing an entry in `NATIONAL_CAP_FEEDS`.

**Rule:** update `tests/unit/source-registry-indexes.test.ts` and `tests/integration/source-commands.test.ts` in the same commit, beside the
counts in `national-cap-service`, `national-cap-index-error-publisher`, `national-cap-philippines-feed` and `national-cap-argentina-times`.

**Why:** the integration test pins the printed line `National warning feeds with no definition: <N>`. A grep for the map's name does not find it.

**Verify:** `git grep -n "National warning feeds with no definition" tests/`.

**Evidence:** 2026-12-16, plan review of cap-shared-bucket-first-six, before the build. 2026-12-29, Algeria: a feed count can also be a sentence (README "27 more") or an exclusion in a test (`code !== 'ph'`).

**Status:** active.

---

## G279 — Two language feeds of one publisher can hold different warnings, and an index can be full

**Trigger:** adding an alert feed whose publisher has one feed per language, or any index with a round number of items.

**Rule:** replay the two histories together and add up the time when the chosen feed has no warning in force while the other has one. Any real
gap is a false ✅: leave the feed out, read both, or never show a ✅ for it. **Do not pair warnings by send time.** A partner sent minutes later
can expire hours earlier, or be marked `Test`. Also compare the index length with the largest number of warnings in force at one time. An
index that always holds exactly N items drops live warnings when more than N are in force, and nothing in it says so.

**Why:** forecasters send a warning in one language only, late in the other, or with other times. Each feed looks healthy when read alone.

**Also:** take the language from the CAP document. The channel of a shared-bucket index says `en` for Spanish and Arabic feeds too. A live
document's signature certificate holds an operator's address in base64, so a search for `@` does not find it: cut the signature from a
fixture.

**Verify:** `sweep.mjs` in the probes folder of plan-cap-shared-bucket-next-group, on fresh downloads.

**Evidence:** 2026-12-16, documents of 2025 and 2026. By send time, Qatar had 0 of 71 Arabic warnings with no English partner and Bahrain 1 of 191, 2026-12-29: South Korea's index of 150 messages holds about 3.5 days, and its messages have no `expires` (not built).
and both were added (`8bf69782`). The diff review replayed them: Qatar 15 gaps (31.5 h), Bahrain 5 (37.7 h), Tanzania 2 (25.3 h), so all three were
taken out again. Libya and Paraguay: none. The Dominican Republic's index holds exactly 50
items, and up to 64 messages were in force. **Closed for the Turks and Caicos Islands 2026-12-20 (`6f9008e5` and the commits before it):**
English alone was quiet for 10.1 h on 2025-10-06 over a Creole warning in force. `languageFeeds` now reads every edition of a publisher.
Measured on its 223 documents: a reference never names a message of another language, and equal `onset`, `expires` and `severity` was always
the same warning (118 pairs, unique on both sides). Both facts are this publisher's only. For the next one, add a table entry and replay
its own history before `groupCapTranslations` is trusted there. A failed edition must be named and must take the ✅ away.
**Closed for Qatar, Bahrain and Tanzania 2026-12-21 (`3ca48567`):** both editions of each are read. English alone would have been a false ✅
for 33.5, 40.6 and 74.4 h. The match is a setting now (`matchTranslations`, off by default). Bahrain: 178 pairs, all one warning, 8 with
other numbers in the two texts (on). Qatar: no pair with equal times (off). Tanzania: 181 pairs, some of two different regions, because the
publisher gives a day's warnings the same times (off, never turn it on). **The folder does not prove the language** (`a782ad07`): a message in
the wrong folder would have joined as a "translation" of another hazard, so the label comes from the document's own `language` when it states one.
**2026-12-25, more-national-warnings:** Cameroon was in force in English only for 146 h and Egypt in Arabic only for 350 h, so both editions
of each are read (no match for either). Reading both is not enough: Egypt's feed was silent for months, and Cameroon ends some
warnings too early (G277), so `withholdAllClear` takes the ✅ of both away for good. The Dominican index is proven to be exactly the 50 newest messages: a warning in force stood outside it for 777 of 5,457 h.
It is not added (G370).

**Update 2026-12-26 (dominican-warnings):** the Dominican feed was added with no ✅ at all. Two warnings that INDOMET seems to have forgotten to cancel make most of its gap (656 of 777 hours). In 104 of 709 warnings the area differs from the place in the headline, so neither decides that a warning is elsewhere.

**Update 2026-12-28 (summary-language-feeds):** a weather summary keeps the raw list of each edition for the length of the call, marks what it shows of it, and still counts the edition as unread.

**Status:** active. Related: [G4], [G8], [G255], [G256].

---

## G280 — A history split into "this year" and "earlier years" can lose a whole year each January

**Trigger:** reading an upstream that keeps the current year in one file and earlier years in another.

**Rule:** find out when the history file is rewritten, and what the current-year file holds on 1 January. Read an archived copy from January or
February, not only today's files. If the year before is in neither file for some weeks, say so in the docs, never ask for a file that cannot hold
the range, and make the live test cut its range to this year and skip with a reason.

**Why:** in any other month the two files join with no gap, so every test and live read passes.

**Verify:** an archived copy of the current-year file from early in a year, beside the history file's last day and its `Last-Modified`.

**Evidence:** MeteoSwiss, 2026-12-16 (`96e5420a`). `recent` starts at 1 January, and `historical` was rewritten on 18 February 2026, so 2025 was in neither
from 1 January until then. 2026 will be missing from 1 January 2027 in the same way.

**Status:** active. Related: [G47], [G274].

---

## G281 — In mountains the nearest station can describe another climate

**Trigger:** choosing a nearest station by distance where the ground is steep.

**Rule:** limit the difference in elevation as well as the distance, and apply both limits **before** the cut to the nearest N, or a summit uses up a try.
Compare with the point's elevation from the main answer, not with a station's. With no elevation, choose no station.

**Why:** a 25 km radius says nothing about height, and a summit's values look like plausible cold ones.

**Verify:** Grindelwald (1,053 m): no Swiss section. Without the limit, its nearest station is Jungfraujoch, about 2,500 m higher.

**Evidence:** 2026-12-16, the design and T7 of swiss-station-history (`96e5420a`, `1e60771e`).

**Status:** active. Related: [G53].

## G282 — A complete point layer cannot prove that an incomplete polygon layer missed nothing

**Trigger:** a radius search that combines points and polygons for the same entities, and treats a matching ID in one layer as coverage of the other.

**Rule:** check each layer's spatial filter before one layer clears a gap in the other. Withhold an all-clear unless every layer that can put an entity in range answered completely.

**Why:** a fire's point of origin can lie outside the search box while its outline reaches the caller. The point query then leaves it out, even though both national lists carry its ID.

**Verify:** an origin outside the box, an outline edge inside the radius, the outline page cut so it omits that row, and a complete empty point list: the answer states the gap and shows no ✅.

**Evidence:** 2026-12-17, plan review codex R1 of us-fires-without-outline; fixed in `ecbbe3ac` (`tests/unit/wildfire-reported-fires.test.ts`).

**Status:** active. Related: [G8], [G208].

---

## G283 — A longitude estimate at the centre latitude can leave part of a search circle out of the box

**Trigger:** a service asks an upstream for a bounding box before the handler filters by great-circle distance.

**Rule:** enclose the whole spherical cap (`sphericalCapBoxes`, `src/utils/tafForecast.ts`). A fake that returns every row whatever the box cannot show this defect, so test the box itself.

**Why:** the widest longitude is reached away from the centre latitude. At 65° N and 500 km, the estimate gives a half-width of 10.6586°; the circle reaches 10.6909°.

**Verify:** a search at 65°, −150° with radius 500 km must ask for a box that holds 65.38°, −160.68° (499.50 km away).

**Evidence:** 2026-12-17, plan review codex R3 of us-fires-without-outline; the NIFC incident request fixed in `ecbbe3ac`. 2026-12-19, nifc-outline-box-and-cache: the NIFC outline request fixed in `03ede44f` (an outline only in the strip gave a false ✅). 2026-12-22, satellite-fire-search: the FIRMS request uses `sphericalCapBoxes` too, and 2026-12-22, small-river-faults: the NWPS gauge request, which still used the estimate, takes the wider of the two. 2026-12-30: the METAR search still used fixed degrees on both axes; at 79° N, 5° of longitude is 106 km.

**Status:** active; lint candidate (a box built from `radius / (111 * cos(lat))`). Related: [G53], [G269].

---

## G284 — A box cached under a rounded key must be built around the rounded point

**Trigger:** a service builds a request box around a point, caches the answer under the point at 2 dp, and the handler then filters the rows by distance from the exact point.

**Rule:** build the box around the rounded point the key names, with the radius plus the cell's half-diagonal (`swobReadings.ts`, `geomet.ts` `getMarineZones`). The key form does not change.

**Why:** two points in one 0.01° cell share the key but not the box. A cold empty answer for the first hides a row 10–10.8 km from the second, which the second's own box would have held, and the handler then prints a clean answer.

**Verify:** two points in one cell, a row 10.5 km from the second and outside a box around the first; after the first warms the cache, the second still matches.

**Evidence:** 2026-12-17, plan review codex R2 of canadian-marine-warnings; fixed in `f63cfaf6`. 2026-12-22, small-river-faults: the NWPS gauge box had a rounded key and an exact request; it is now rounded outward once and both use it.

**Status:** active. Related: [G6], [G283].

---

## G285 — An OGC API server answers an unknown query parameter with 200 and an empty list

**Trigger:** a new filter parameter on an `api.weather.gc.ca` (pygeoapi) collection, such as `point=`, `limit=`, or a property filter.

**Rule:** before relying on a parameter, check live that the answer with it holds the same ids as the answer without it. Only `bbox`, `limit` and `offset` were verified on `marineweather-realtime`.

**Why:** `point=-63.3,44.4` and `foo=bar` both answered HTTP 200 with zero features and no error. That is exactly the shape of "no zone here", so a mistyped parameter becomes a quiet all-clear.

**Verify:** `curl 'https://api.weather.gc.ca/collections/marineweather-realtime/items?f=json&foo=bar'` returns `numberReturned: 0`.

**Evidence:** 2026-12-17 design probe of canadian-marine-warnings; `limit=100` checked in `f63cfaf6`.

**Status:** active. Related: [G4].

---

## G286 — A formatter test handed precomputed totals cannot see a display cap applied before counting

**Trigger:** a test of a rendered summary builds the statistics object itself and passes it to the formatter, while the answer also lists only the first N rows.

**Rule:** drive at least one test from raw rows through the function that computes the totals, with more rows than the display cap and the counted feature only on rows past the cap.

**Why:** a regression that computes the totals over the listed rows (`rows.slice(0, 10)` before the count) passes every formatter test, because those tests never run the count.

**Verify:** in `get_lightning_activity`, 26 strikes with a current only on the 11th and 26th must read "2 of 26" at every detail level.

**Evidence:** 2026-12-17, diff review codex F2 of lightning-unsent-values (mutant M24 survived the plan's tests); locked in `e5db9dbe`.

**Also:** a test that claims a total over every section needs one counted row in each section. The storm-report test had bad rows under wind and hail only, so a parser that did not count bad tornado rows passed (2026-12-23, storm-reports-unread-rows, diff review `codex-M1`).

**Status:** active. Related: [G13].

---

## G287 — A distance helper that compares raw longitudes picks the wrong point across 180°, and a ring that starts at its nearest corner hides it

**Trigger:** measuring from a point to a polygon or a line near the 180° line, or removing a refusal that kept such points away from the measurement.

**Rule:** move the whole ring by 360° to the point's side before any arithmetic on longitude differences (`nearSideRing`, `src/utils/firePerimeter.ts`). Never move single vertices. Test with a closed ring that starts at each of its corners.

**Why:** the haversine distance wraps at 180°, but the choice of the nearest point on an edge does not, so it takes the wrong end of the edge. A ring that starts at its nearest corner still gives the right number, because that corner is measured as an end point.

**Verify:** from (51.38, 179.27), the closed diamond −179.6/51.4, −179.3/51.6, −179.0/51.4, −179.3/51.2 is 78.44 km away from every start corner. The fault gives 101.43 km from three of the four. Since the search of G294 the distance repairs itself, and only the inside test in `tests/unit/fire-perimeter.test.ts` ("reads the moved ring") fails when a ring is not moved.

**Evidence:** 2026-12-19, nifc-outline-box-and-cache (`db6584c9`). A box error had hidden it: without this fix, removing the error would have dropped a fire inside the default radius and given a ✅.

**Status:** active. Related: [G205], [G269], [G283].

---

## G294 — The nearest point picked on a flat projection is not the nearest point on the sphere

**Trigger:** measuring from a point to a line or an outline, when the distance then decides a radius filter or a band.

**Rule:** choose the nearest point with the same measure that the filter uses. `edgeDistanceKm` (`src/utils/firePerimeter.ts`) searches along the edge on
`calculateDistance`, and keeps the flat foot only as the start. Measure both end vertices too: the flat foot can clamp to the wrong one.

**Why:** the flat foot's distance is always too long, so a thing just inside the radius is dropped, in the worst case under a ✅. The error grows with the
edge and the distance: at 500 km, 0.06 km for a 1 km edge and 1.5 km for a 33 km edge. Short live edges hide it.

**Verify:** from (65, -150) the rectangle -160.708…-160.688 by 65.25…65.55 is 499.866 km away; the flat foot gives 500.081 km.
`tests/unit/fire-perimeter-edge.test.ts` and `wildfire-edge-distance.test.ts`.

**Evidence:** 2026-12-20, wildfire-edge-distance (`d835d6a5`); found by the diff review of nifc-outline-box-and-cache (codex B2).

**Status:** active. Related: [G287], [G13].

---

## G288 — A join of two separately cached pages must not treat the same id as the same row

**Trigger:** one search is split into two requests, each cached under its own key, and the rows are put together with repeats removed.

**Rule:** drop a later row only when its whole content is identical to an earlier one. When two versions differ, keep both and let the distance filter decide.

**Why:** when one half fails, only the other half is cached. A retry then joins an old page with a new one. If the id decides, the old version wins, and a fire that has since grown into the radius is hidden behind its old outline.

**Verify:** the block "two halves from different refreshes" in `tests/unit/wildfire-date-line.test.ts`.

**Evidence:** 2026-12-19, diff review codex B1 of nifc-outline-box-and-cache: the retry gave a false ✅ with the fire 98.3 km away.

**Status:** active. Related: [G6], [G287].

---

## G289 — A test proxy that destroys one side when the other closes drops bytes it has not sent

**Trigger:** a test proxy or relay with `upstream.on('close', () => socket.destroy())` beside `upstream.pipe(socket)`, or a test that fails at
random with `ECONNRESET` in place of `end` on a large body.

**Rule:** on the origin's close, destroy the client's socket only when `!socket.writableEnded`. Do not remove the line: an origin that dies
mid-body sends no `end`, and the client would wait until its timeout.

**Why:** after the origin's `end`, `pipe` calls `socket.end()`, which still has to send what the proxy holds. The origin's socket can close
before that is done, and `destroy()` drops the rest.

**Tests that prove nothing here:** a client that reads at once never shows it (0 of 400). Only a slow reader does, in 2 to 3 % of runs.
The three integration files that use the guard stay green with it inverted, so a green suite says nothing about it.

**Verify:** a client that spends 1 ms on each chunk of an 8 MB body: 13 of 400 bodies cut with the plain destroy, 0 of 500 with the guard. The
number of cut bodies equals the number of times the proxy held bytes when the origin closed.

**Evidence:** 2026-12-19, proxy-tunnel-large-body. The test failed CI for v1.89.0, v1.91.1 and v1.91.4 and the publish run of v1.91.3. It read
like a fault in the tunnel; the tunnel lost nothing.

**Status:** active. Related: [G276].

---

## G290 — A moved server clock does not move the date of a live upstream

**Trigger:** a live check across midnight, an expiry or a season that shifts `Date.now` in this server only.

**Rule:** the part that reads the cache can be proven that way. A request made after the shift gets the upstream's real date, so do not require
the shifted date there. Count the requests, require the render to follow the body that came back, and prove the date itself offline.
Keep the step shorter than the entry's lifetime: a one-hour step expires a 15-minute or one-hour entry, so the old code asks again too and
the test passes without the fix. 23:55 to 00:05 works for all of them.

**Why:** Open-Meteo's `forecast_days` starts at its own local today. After a one-hour shift over midnight, `days: 1` asked again and still got
the same date. A check that demands "today" fails on correct code.

**Verify:** `.claude/scratch/forecast-past-midnight/midnight.mjs`, the `d1` rows; offline, the `days: 1` rows of
`tests/unit/openmeteo-past-midnight.test.ts`.

**Evidence:** 2026-12-19, forecast-past-midnight (plan review codex R1). 2026-12-20, other-forecasts-past-midnight (plan review codex R2).

**Status:** active. Related: [G6], [G226].

---

## G291 — The first sample of a forecast is not the local date it was sent

**Trigger:** code that takes "today" from the first entry of an hourly forecast series.

**Rule:** take the date from the response's `Date` header in the point's zone. Use the first day only when that header cannot be read.

**Why:** the series starts at a whole hour that has already begun. An answer sent at 00:07 can start at 23:00 of the day before, so a cut that
counts from the first sample keeps yesterday for as long as the answer is held, a 304 included.

**Verify:** `sentDate` in `src/services/metno.ts`; the "sent just after midnight" row of `tests/unit/metno-past-midnight.test.ts`.

**Evidence:** 2026-12-19, forecast-past-midnight (diff review codex B1): at 10:07:40Z the live Oslo answer still started at 09:00Z.

**Status:** active. Related: [G6], [G290].

---

## G292 — An answer that was on its way over a boundary can replace a newer one in the cache

**Trigger:** a cached body whose meaning depends on the local date, stored with its time of receipt.

**Rule:** note the time before the request as well. When the boundary passed in between, serve the answer once and do not store it. Read the
receipt clock once: the same instant answers the midnight check and becomes the stored `receivedAt`, with no work between them.
A new getter whose body starts with the local date, a one-day "today" block included, reads and writes through the same helpers
(`readForecastEntry`, `storableEntry`), or cuts its own parsed shape at read. Four getters were missed the first time.

**Why:** the time of receipt says "today" for a body that starts with yesterday, so the cut at read removes nothing. A slow old request that ends
last also overwrites the newer answer.

**Verify:** `storableEntry` in `src/services/openmeteo.ts` at its eight writes, and `crossedMidnight` at agriculture's; the "over midnight" rows and "keeps the newer answer" in
`tests/unit/openmeteo-past-midnight.test.ts`, `openmeteo-past-midnight-readers.test.ts` and `agriculture-past-midnight.test.ts`.

**Evidence:** 2026-12-19, forecast-past-midnight (diff review codex B2). 2026-12-20, other-forecasts-past-midnight (`4aa1f62e`, `f27078e4`). 2026-12-21, openmeteo-time-axis-guard (diff review codex B1: a
time-axis scan between two clock reads kept an ended day).

**Status:** active. Related: [G6], [G290].

---

## G293 — Synchronous work can pass a deadline and still win the race against its timer

**Trigger:** a wait made of `Promise.race([work, timer])`, or a flag that only the timer's callback sets, around steps that parse a body.

**Rule:** keep the end instant (`performance.now()` plus the limit) beside the timer. Test the clock before each request and once more after the
race. The timer only wakes a wait in which nothing else happens.

**Why:** a timer callback cannot run during synchronous work. When a parse starts before the limit and ends after it, its promise settles first,
so the code behind it runs before the callback: the flag still says "in time", one more request starts, and a last step wins the race late.

**Verify:** make `isOver` (`src/utils/boundedSection.ts`) or `isStopped` (`src/handlers/meteoSwissSection.ts`) return the flag alone; the
"limit passes inside" rows of the SMHI and Swiss section tests go red. In a new test, move `performance.now` inside the fake's answer and fire no timer.

**Evidence:** 2026-12-19, station-section-deadline (found by the Swiss section's diff review, codex B1). On the built server, with the event loop
blocked for 12.1 s after a real file, `main` asked for one more file or showed the section; the branch did neither.

**2026-12-22 (`duplicate-omission-logs`):** six more sections had the flag alone and could log one failure twice. They share `runBoundedSection`
(`src/utils/boundedSection.ts`) now; use it for a new section. In a test of a late rejection, wait a whole event-loop turn (`setImmediate`)
before you read the log: after one `await Promise.resolve()` the late handler has not run, and the row passes whatever the code does.

**2026-12-24 (`section-wait-helper`):** the city forecast, rip current and SMHI sections use the helper too. It returns a text that is finished
late, so a section that must not show one needs its own `isOver()` test after the render. That test covers the work up to the end of the
render, not the few promise steps after it.

**2026-12-25 (more-national-warnings):** `refresh()` in `src/services/nationalCap.ts` reads the clock too: before each new document, before
each new polygon, and when it decides whether a cut list may be cached (`tests/unit/national-cap-refresh-deadline-clock.test.ts`). Two gaps
stay: the retry of a document already being read, and a first request that waits in the feed's limiter, can still start after the limit. The
result is discarded and counted as not loaded. Do not simply
refuse that retry: its document would then count as settled, and a list that was cut short would be cached for five minutes.

**2026-12-25 (section-helper):** the snowpack section and the drought line had no wait at all, so a dead server held `get_current_conditions`
for 30 to 55 seconds. Both use `runBoundedSection` now (20 s and 12 s). A few cold requests in one minute do not show the slow tail: SNOTEL
took 2.1 s at most in four pairs, and 11.4 s a quarter of an hour later.

**Status:** active. Related: [G114], [G201], [G20].

---

## G295 — A source can publish an issue before the time it stamps on it

**Trigger:** a freshness test on a scheduled forecast or bulletin that refuses a time stamp ahead of the clock.

**Rule:** compare the stamp with the publish time of the same record (`lastUpdated`, the `Date` header) over many records before you set the
limit for a time ahead of the clock. A limit of 5 minutes covers clock error on an observation. It does not cover a scheduled issue.

**Why:** the stamp of a scheduled product is its nominal time. When the feed keeps only the newest issue, a refused stamp leaves nothing to show,
for every place of the region at once, and with no log line. A capture taken between two issues does not show it.

**Verify:** `CITY_FORECAST_FUTURE_SKEW_MS` back to 5 minutes turns the "22 minutes before its own stamp" row of
`tests/unit/city-forecast.test.ts` red.

**Evidence:** 2026-12-21, canada-city-forecast, `50374ef2`. At 16:45Z, 51 of 54 Alberta places carried 17:00Z; ECCC had published them 17 to 22
minutes before that stamp.

**Status:** active. Related: [G4], [G272].

---

## G296 — A new service file with no definition moves a count in two test files

**Trigger:** a new file in `src/services/` with a `state: 'none'` entry in `UNMAPPED_SERVICES` (`src/sources/products.ts`).

**Rule:** change the count in `tests/unit/source-registry-indexes.test.ts` (`undefinedFiles`) and in
`tests/integration/source-commands.test.ts` (`Service files with no definition`) in the same commit, and name both in the plan.

**Why:** `source-registry.test.ts` compares the two lists by name and passes. The counts are pinned elsewhere, in files that never name
`UNMAPPED_SERVICES`, so a plan that lists `source-registry*` as unedited stops at a red gate.

**Verify:** `npx vitest run tests/unit/source-registry-indexes.test.ts tests/integration/source-commands.test.ts`.

**Evidence:** 2026-12-21, canada-city-forecast (plan review, gemini R2); the count moved from 34 to 35.

**Status:** active. Related: [G278].

---

## G297 — Luxon reads a missing zone, `local` or a number as a zone, so an upstream zone must be a real name

**Trigger:** a time zone taken from an upstream answer (`points.properties.timeZone`) that decides which day a text means.

**Rule:** accept it only when it is a string and `IANAZone.isValidZone` (Luxon) accepts it. `isValidTimezone` does exactly that since 2026-12-25; never ask
`DateTime.setZone(...).isValid`. Else use the caller's fallback zone, and give the same zone to the date arithmetic and to the formatter.

**Why:** Luxon reads `undefined`, `null` and `'local'` as the host's zone, and a number as an offset in minutes: a station zone of `123` printed `UTC+2:3`. The
day names are then right on a developer's machine and wrong on a UTC host.

**The fallback can be wrong where the answer itself is right.** An Open-Meteo answer has its own UTC offset. `tz-lookup` names Santiago for Coyhaique, an hour
behind in winter. Read the clock of an answer through `clockZoneOfAnswer`, which compares the two. See [G368].

**`system` and `default` too, in any case (2026-12-25).** An upstream name must pass `IANAZone.isValidZone` before Luxon counts midnights in it. Without a
valid name and without two usable coordinates, nothing is cut (`tests/unit/openmeteo-unreadable-zone-cut.test.ts`).

**Verify:** `npx vitest run tests/unit/rip-current-section.test.ts`: the Guam rows force the default zone to UTC.

**Evidence:** 2026-12-21, us-rip-current-risk (plan review, codex R1), `9b9b4d31`.

**Status:** active. Related: [G162].

---

## G298 — A field read from a bulletin can say less than the headline above it

**Trigger:** a parser that takes one labelled value (a risk word, a level) from a text that also has a free headline or statement.

**Rule:** before the output is settled, compare the value with every headline of the same segment over a week of texts. Read the whole
rendered answer too, from the top: an older line can say the opposite of the new one.

**Why:** a parser can agree with the text on every value and still mislead. The NWS keeps the risk in force now in the headline, and
the day lines can start tomorrow.

**Verify:** `npx vitest run tests/unit/surf-zone-forecast.test.ts`: the San Juan `PRZ010` block shows a HIGH headline over `Sunday: Moderate`.

**Evidence:** 2026-12-21, us-rip-current-risk, `540a1af0` and `087eb70e`. In 10 of 570 segments a HIGH headline stood over days that never say High, and
the marine answer opened with `Good conditions for most activities` on a High day.

**Status:** active. Related: [G11], [G47].

---

## G299 — Vitest's JSON reporter writes a file into the checkout, not JSON to stdout

**Trigger:** a script (a mutation run, a count) that reads the result of `vitest run --reporter=json`.

**Rule:** give it `--outputFile=<scratch path>` and read that file. Do not parse stdout.

**Why:** Vitest 5 writes `.vitest/json/output.json` in the checkout and prints only its path. A script that looks for JSON on stdout
finds none, and `.vitest/` is not ignored, so it stands in `git status` as an untracked path.

**Verify:** `npx vitest run tests/unit/marine-safety-line.test.ts --reporter=json` prints `JSON report written to …`; then remove `.vitest/`.

**Evidence:** 2026-12-21, marine-safety-line-waves (diff review codex, Vitest 5.1.2). The builder's first mutation script failed this way.

**Status:** active. Related: [G27].

---

## G300 — A refused request can keep a publisher's limit alive

**Trigger:** an upstream answers HTTP 429 to part of a fan-out, and the client retries, polls, or simply asks for the rest again.

**Rule:** read the refusal's body for the limit. Find out whether refused requests count, with two tests that differ only in that: one request a minute until it clears, then no request at all for the stated window. If they count, stop at the first refusal, wait from the **last** one, and show the user when to ask again. Judge the pause where the request starts, with no `await` between the check and the send (G20). Forget a pause that has ended: with only a time compare, a corrected clock can bring it back.

**Why:** SMN Argentina allows 180 documents in 10 minutes. With one probe a minute the refusal still stood after 11 minutes; after 11 quiet minutes the remaining 107 loaded in 8 seconds. The one retry per document and the refresh every 5 minutes kept it alive, so 107 warnings never loaded however often the user asked.

**Verify:** `tests/unit/national-cap-refusal-pause.test.ts`. A test that gives several expiry times to one service passes for the wrong reason: the first follow-up caches its list for 5 minutes. Use one service for each time.

**Evidence:** 2026-12-21, argentina-refused-reads. A captured index can also hold a repeated entry (288 items, 287 documents), so give replayed bodies by URL, never by request number.

**Status:** active. Related to G260, G266, G271.
---

## G301 — A tool with no unit parameters can sit inside one that has them

**Trigger:** a render that reads the server's own unit or clock setting (`resolveUnitPreferences(undefined)`) because its tool declares no unit parameters.

**Rule:** check who else calls the handler. `get_weather_summary` declares `units` and `time_format` and calls the air-quality handler, so the caller's choice must reach the render as a trailing optional argument. Do not read it from `args` in the inner handler: a stray value in the standalone tool would become an error.

**Why:** the inner tool looks right on its own, and its tests pass. A before/after comparison that turns every time into one form also hides it, because the 12-hour and the 24-hour text then compare equal. Compare the clock form separately from the value.

**Verify:** the summary rows of `tests/unit/historical-date-form.test.ts`; pass `undefined` in place of the clock in `weatherSummaryHandler.ts` and three go red.

**Evidence:** 2026-12-21, metric-date-order: plan, plan review and a live comparison of 28 answers all missed it; the diff review found it (codex-R3, `6872f8db`).

**Status:** active. Related: [G19], [G21], [G52].

---

## G302 — "24 rows later" is 24 hours later only when no hour is missing

**Trigger:** code that reads an hourly series at an offset (`start + 24`) and prints the offset as a time.

**Rule:** compare the two time strings of the answer, both read as UTC, and leave the line out when they are not that far apart. Do not add zone or
clock-change handling: Open-Meteo's axis keeps one fixed offset for the whole answer.

**Why:** the values stay index-aligned when an hour is missing, so the wrong hour gives a plausible number, and here the opposite word.

**Verify:** the two "is missing" rows of `tests/unit/hourly-forecast-lines.test.ts`; without the check in `pressureTrendLines` both go red.

**Evidence:** 2026-12-22, hourly-pressure-trend (diff review codex-F1): with one hour removed, `rising` became `falling`. Live, Rome on 2026-10-25
and New York on 2026-11-01 had no repeated hour, and seven 16-day forecasts stepped by 3,600 s throughout.

**Status:** active. Related: [G162], [G215].

**Extension (2026-12-24, past-weather-small-faults).** The same holds for the ends of a period: name the
first and the last row from the answer's own times, never from the requested start plus a row number.
A fixture with no missing hour cannot tell the two apart (diff review `codex-M1`).

---

## G303 — A test that changes `TZ` can pass because Luxon still has the old zone

**Trigger:** a test that sets `process.env.TZ` to prove that the host's zone cannot move a date, in code that uses Luxon.

**Rule:** call Luxon's `Settings.resetCaches()` after each change of `TZ`, the restore included. Then assert one host-zone date that must differ, so
the test proves its own switch.

**Why:** Luxon keeps the first host zone it saw. Later rows run in that zone, and on a UTC host, which is the usual CI case, a date read in the
host's zone looks right in every row.

**Verify:** in `src/utils/snowAndFreezingLevel.ts` read the day label with `DateTime.fromJSDate(new Date(date))`; the Pago Pago row of
`tests/unit/snow-and-freezing-level.test.ts` goes red with `TZ=UTC`, and stays green without the `resetCaches()` call.

**Evidence:** 2026-12-22, hourly-snow-on-ground (diff review codex-F6): the guard was blind on a UTC host.

**Status:** active. Related: [G162].

---

## G304 — One place in the archive can change from snow to ice in the middle of a range

**Trigger:** code that reads a whole archive series and decides something from its highest or lowest value.

**Rule:** apply a limit to each value, not to the maximum. Leave out and count the values past the limit, and keep the rest.

**Why:** the archive changes models over time. At Zermatt (46.02, 7.75) `snow_depth_max` is 1.08 m on 8 January 2025 and 33.33 m from the next
day. A rule on the maximum called the whole range permanent ice and hid 39 normal days out of 41.

**Verify:** `tests/unit/past-snow-depth.test.ts`, the "one day of ice" rows.

**Evidence:** 2026-12-22, archive-snow-on-ground: the plan and its review had the rule on "any value"; only the live run by day showed the fault.

**Status:** active. Related: [G160].

---

## G305 — A publisher can put a local time label on UTC times, and a correction must not outlive the fault

**Trigger:** a feed's stamps carry a local offset, and a warning seems to start or end some whole hours late; or any code that corrects a
publisher's times.

**Rule:** look for a second clock (the index's `pubDate`, HTTP `Last-Modified`, the time of the read) and for period ends that make no sense in
local time. Then make each document prove its own fault before its times are moved. Never correct a whole feed, by date or by a sample. Test
each product after a repair, in true local time and labelled `Z`: nothing may change. Keep `sent` as published, because references name a
message by it (G239).

**Why:** SMN Argentina labels UTC times `-03:00`, so a one-hour notice stayed for four hours. A correction moves the end of a warning three hours
earlier. On the day the publisher repairs the feed, a feed-wide correction hides warnings that are in force.

**Verify:** `tests/unit/cap-mislabelled-utc.test.ts`, the rows "after a repair".

**Evidence:** 2026-12-22, argentina-warning-times (`7d2eef66`): 451 of 451 area warnings end at SMN's six-hour period ends only in UTC. The same
documents rewritten to true local time gave 0 corrections.

**Status:** active. Related: [G239], [G246], [G277], [G295].

---

## G306 — A service's injected clock and the cache's clock move apart in a test

**Trigger:** a test moves an injected `now` to cross a list TTL while a longer-lived cached document stays.

**Rule:** build the service with its default clock and use fake system time, so both clocks move. Count the index reads and the document reads
separately.

**Why:** the national CAP service filters by `this.now()`, but `src/utils/cache.ts` expires by `Date.now()`. Moving only the injected clock leaves
the list cached, so the test passes and never reaches the document cache.

**Verify:** the 13:22Z and 16:22Z row of `tests/unit/national-cap-argentina-times.test.ts` goes red when the correction runs after the cache write.

**Evidence:** 2026-12-22, argentina-warning-times plan review (codex-R5).

**Status:** active. Related: [G166], [G271].

---

## G307 — A proof about one time in a message says nothing about its other times

**Trigger:** code that moves several times of a warning because one of them was proven wrong by another clock.

**Rule:** before a live period is made shorter, look for a time in the same document that contradicts the fault, and then leave the whole document
as published. Test a repair of one field at a time, and a true document beside an index date that is too old. A test of a full repair does not
show this.

**Why:** a mislabelled `sent` with a repaired `expires` was corrected to an end one hour before the issue, so a live warning became a ✅.

**Verify:** `tests/unit/national-cap-argentina-times.test.ts`, "a repair that reaches one field first hides no live warning".

**Evidence:** 2026-12-22, argentina-warning-times diff review (codex-B1). Simulated states; SMN had sent neither.

**Status:** active. Related: [G277], [G305].

---

## G308 — Tiles chosen by their centre do not cover the area they were chosen for

**Trigger:** choosing cells, tiles, zones or index files for a search area (geohash subscriptions, a regional data file, a request box), above all when a claim about the whole area rests on the choice.

**Rule:** admit a cell when the cell overlaps the area, never when its centre is inside it. Test the **purpose** with one property test: every point that the final filter would accept (here `calculateDistance` within the radius) falls in a chosen cell. Seed the points, put most on the edge, include both poles and ±180°, count the points checked, and add a point exactly on a cell edge. When a budget limits the number of cells, coarsen the cells; never cut the set.

**Why:** a cell is often larger than the area, so its centre lies outside while the area is partly inside it. Tests of the method (counts, the start tile, parity with the earlier tiler) all pass over the hole. The bounding box has its own trap: a circle is widest poleward of its centre, so a half-width taken at the centre latitude is too narrow (G283). A random sample does not hit a cell edge, so the outward rounding needs its own row.

**Verify:** `npx vitest run tests/unit/geohash-coverage.test.ts`; put a centre test back in `listCircleTiles` and the seeded row goes red.

**Evidence:** 2026-12-22, lightning-coverage-claim. At 50 km Seattle was watched through one tile, and a strike 2.4 km away was never received under `🟢 SAFE`, `60.0 of 60 minutes`. Up to 73 % of the circle was not watched at Atlanta. T2 (`153414b4`): 148,796 points on the built tiler, none uncovered; removing the rounding survived the seeded test and was caught only by the edge row.

**Same trap, a regional data file:** 2026-12-22, satellite-fire-search. The FIRMS file was chosen from the search centre. From Mersin at 500 km the answer held 8 of 296 detections. The chooser now needs the whole circle inside a region's box, and the box table is itself a claim about files whose edges NASA does not publish: two of its boxes reached, or nearly reached, past their file. `tests/live/firms-region-coverage.test.ts` compares each box with the `Global` file. A region with no rows that day proves nothing, so the test prints it as not tested.

**Second lesson, fixtures:** 60 "one tile" test points were one tile only because of the fault. A fixture that depends on a chooser needs a guard test that states what it relies on (`5b799ae1`).

**Status:** active. Related: [G131], [G283], [G205], [G8] (a trimmed collection must not back a claim), [G65].

---

---

## G309 — Adding a kind of item to an assessed set changes every sentence that says "all" or "nearest"

**Trigger:** letting one more kind of item (a fire type, a warning class, a station kind) take part in an assessment that already has summary sentences.

**Rule:** list the sentences that speak for the whole set ("All fires within radius…", "Nearest fire…", "none of them…") and check each one with the new kind present, with every read complete and with nothing else in the answer. Keep the old sentence only where the old kinds are alone. In the scope test, use the smallest answer: an extra item can take the already scoped branch and hide the fault.

**Why:** the level was right and the copy was wrong. The plan's own scope test held a named report, and a report alone already selects the scoped sentence.

**Verify:** `npx vitest run tests/unit/wildfire-fire-type.test.ts tests/unit/wildfire-unshown-tier-fire.test.ts`; search for the burn only in the first five outlines (`const scoped` in `formatSafetyAssessment`) and two tests go red.

**Evidence:** 2026-12-22, untyped-fire-safety, plan review `codex-R1`. An unknown outline, 100% contained at 12 km, beside a prescribed burn at 0% and 4 km, would have read "All fires within radius are 100% contained". The same fault came with incident complexes in v1.88.0 (`codex-B2`).

**Extended 2026-12-23** (`3780be78`, wildfire-contained-sentence): the exception for plain wildfires is gone, because "All fires" beside a burn was false for them too. In the tests, also put the one excluded item just past the display limit: a check that reads only the entries shown passes every test whose burn is in the list (diff review `codex-F1`).

**Status:** active. Related: [G68], [G208], [G95].

---

## G310 — Two builds on one address share the publisher's quota

**Trigger:** You compare live answers from two builds, and the feed limits
requests per address (SMN Argentina: 180 documents in 10 minutes).

**Rule:** Do not run both builds live. Run the new build alone on the live feed,
in one process that stays alive across the questions. Compare the two builds
offline, on one set of recorded or generated answers and one clock.

**Why:** The second build starts with an empty cache and no pause of its own,
while the publisher still counts the first build's requests. It then shows fewer
warnings, even when the two builds are the same.

**Verify:** Before you compare text, compare the `could not be loaded` counts of
the two answers.

**Evidence:** 2026-12-22, plan review of `alert-list-faults` (`codex-R3`). Each
`NationalCapService` holds its own pause in memory; the allowance is per address.

---

## G311 — A cache that stores progress must hold the whole job

**Trigger:** A long list is read in parts over several calls, and what was read
is remembered only in an LRU cache whose size an operator can set.

**Rule:** Give that cache a minimum size above the largest list, in a named
constant, and keep it apart from caches that other keys fill. Test it at the
smallest size the setting allows. Other feeds are other keys: a feed that limits its
requests has a cache of its own (`documentCacheFor`, 2026-12-24).

**Why:** Below the list length, each part evicts the one before. No call fails
and each answer honestly says that some are missing, but the list is never
complete, however often the caller asks.

**Verify:** With `CACHE_MAX_SIZE=100` and 304 documents behind a limit of 180,
the second question gives all 304 and the third sends no document request
(`tests/unit/national-cap-document-cache.test.ts`).

**Evidence:** 2026-12-22, `alert-list-faults`. The default of 1,000 hid it;
`docs/TOOLS.md` described it as a limit of the setting. Related: [G6], [G7].

---

## G312 — An outer cache hit hides what the inner cache does

**Trigger:** You test how long an item stays in a cache that is read only after
another cache (a feed's list) has missed.

**Rule:** Check the lifetime at the write: spy on `Cache.prototype.set` and
expect the literal number. For a read test, step past the outer cache's lifetime
before every question. When one request serves several records, keep its answer
for the shortest lifetime among them.

**Why:** Inside the outer lifetime no question reaches the inner cache, so "not
read again" passes whatever the inner lifetime is.

**Verify:** Change the inner lifetime to 1 ms. A test must fail.

**Evidence:** 2026-12-22, diff review of `alert-list-faults` (`codex-MA1`,
`codex-B1`): the 1 ms mutant passed all ten tests, and a dated copy of a warning
kept an old polygon for its undated copy. Related: [G6].

---

## G313 — An archive's advertised start date is a claim about its oldest files, so read one

**Trigger:** a source with one file per day, month or year, and a first date in the code, a message or the docs from which "the archive is available".

**Rule:** before you state that date, parse a real file from the start of the range, one from the middle and one from the end with the real parser. When one is refused, find the day on which the shape changed and accept each exact old shape by name. Do not loosen the match.

**Why:** a per-day failure line is honest for one bad day, but it hides a whole refused period: each answer looks like an outage of the source. Tests use a recent fixture, and a live check uses recent days, so neither meets the old shape.

**Verify:** `for d in 111001 120805 120806 120807; do curl -s "https://www.spc.noaa.gov/climo/reports/${d}_rpts_filtered.csv" | head -1; done` prints three spellings of the tornado column.

**Evidence:** 2026-12-22, storm-reports-unread-rows. The code and the docs gave 2011-10-01 as the first day; all 35 sampled files from then to 2012-08-02 were refused, because SPC wrote `F-Scale` before `F_Scale`. Fixed in `34b4846b`.

**Status:** active. Related: [G4] (never trust the 200 alone), [G28] (a probe that fails reports as a clean negative).

---

## G314 — A client that subscribes again by itself hides a refusal, and a half-refused subscribe leaves live filters

**Trigger:** code that claims "this topic is watched" over a client library that restores
subscriptions after a reconnect, or that rolls back a multi-topic subscribe when it fails.

**Rule:** own the resubscribe. Turn the client's own one off (`resubscribe: false` in mqtt.js), send the
tracked topics from your `connect` handler, and read the answer topic by topic. Count a topic as
watched from its acceptance on the current connection, never from the request or the connect. Give each
request a number, so a late answer cannot vouch for a topic that was dropped and asked for again. When
one refusal makes you roll back a whole request, unsubscribe the topics the broker did accept.

**Why:** mqtt.js 5.17.0 drops a topic that is refused in its automatic resubscribe, stays connected and
emits nothing. One code of 128 makes the whole call an error although the broker installed the other
filters. The two owners also cannot be mixed: with the client's own resubscribe on, it records the
topics first, so your repeat subscribe sends nothing and reports success with no codes.

**Verify:** `npx vitest run tests/integration/lightning-refused-tile.test.ts`, then remove
`resubscribe: false` alone: it must go red.

**Evidence:** 2026-12-23, lightning-refused-tile (`1fc44c69`, `11070109`; plan review codex R3). An area
with a refused tile read plain SAFE an hour after the reconnect.

**Status:** active. Related: [G20], [G44], [G315].

---

## G315 — An offline subscribe outlives its callback, and a refusing CONNACK ends the reconnects by default

**Trigger:** any `subscribe`, `unsubscribe` or `publish` on an mqtt.js client that may not be connected,
a change to how the client reconnects, or a test that fails a connection on purpose.

**Rule:** send packets only on a live connection: wait for `connect`, then subscribe. To fail a
connection in a test, reset the socket. Do not answer with a refusing CONNACK, unless that is the case
under test: it is not a network failure, and the service waits longer after it. Set the wait after a refusal
in the `error` handler, synchronously. Later is too late for that try.

**Why:** mqtt.js 5.17.0 queues a packet that is sent offline. The next failed attempt ends its callback
with `Connection closed`, but the packet stays in the queue and goes out on the next connect. The caller
has rolled back by then, so the broker feeds a filter that nothing tracks. `resubscribe: false` does not
change this. Separately, a CONNACK with a refusal code raises `error` and `close`, and then the client
never tries again (`reconnectOnConnackError` is off by default). The service now sets that option. mqtt.js
(read at 5.18.0) emits `error` first and then starts its timer with `options.reconnectPeriod` as it is at that
moment, so the handler can still change it. `error.code` is a number, 1 to 5, for a refusal, and a string for a
network failure.

**Verify:** `npx vitest run tests/integration/lightning-failed-first-connects.test.ts`. Remove the wait
after the 100 ms poll in `ensureConnected`: it must go red. For the refusal:
`npx vitest run tests/integration/lightning-refused-connection.test.ts`. Remove `reconnectOnConnackError`, or
set the wait in a microtask: it must go red.

**Evidence:** 2026-12-23, lightning-refused-tile (diff review codex B1, widened at triage). Two areas
waiting while two connects failed: none tracked, both filters installed. The older test C5 pinned the
offline subscribe as harmless, because its fake client has no queue. 2026-12-25, lightning-recent-strikes: one
refusal had kept the feed down until a restart.

**Status:** active. Related: [G314], [G44].

---

## G316 — A new request order can change an answer that depends on when a document arrived

**Trigger:** you change the order, the number at once or the pace of document requests in a refresh.

**Rule:** look for every rule that compares a published time with the time of arrival, and state what a later arrival does to it. "All documents load, so the answer is the same" is not a proof.

**Why:** Argentina's short notices have no time in the index. Their three-hour label fault is corrected only when the document arrives soon after its issue (`correctMislabelledUtc`). A notice that is read a few seconds later can miss that proof, and then it shows its published times.

**Verify:** `git grep -n "this.now()" src/services/nationalCap.ts`, and read each use inside the document stage.

**Evidence:** 2026-12-23, argentina-first-read, diff review `codex-B1`. The window is one instant about 2.5 hours after the issue, inside one refresh of 40 s at most. The warning is then shown too long, never hidden. Deferred.

**Status:** active. Related: [G6], [G310].

---

## G317 — NOAA observation rows are not hourly, come newest first, and stop at 500

**Trigger:** you read `/stations/<id>/observations` for a range, or you turn a number of rows into a number of days.

**Rule:** count on 92 to 131 rows a day at a busy station, and about 24 at others. A full answer has lost the start of the range, not the end. `limit` above 500 is refused with HTTP 400. `pagination.next` does not show a cut: complete answers have it too, and it drops `start`.

**Why:** "168 = one week" was true for hourly rows only. A 3-day range at Denver airport lost its first 37 hours, and the answer did not say so.

**Verify:** `gunzip -c` a saved answer, or read one live, and compare the oldest `timestamp` with the `start` of the request. Pick an airport: the nearest station to a city centre can be an hourly one, and then nothing is cut.

**Evidence:** 2026-12-23, us-past-weather-cut: KDEN 320 rows in 3 days and 703 in a week, KSEA 380 and 812.

**Status:** active. Related: [G7], [G47].

---

## G318 — ACIS marks only the first day of a multi-day amount with `S`; the days inside it are `M`

**Trigger:** you read, count or skip `S`, `<n>A` or `M` cells of an RCC ACIS answer.

**Rule:** after an `S`, an `M` is part of the run until the next reading. An `M` with no `S` before it is a missing day. An `<n>A` with only `M` before it in the range may have started before the range.

**Why:** the code counted `S` cells to get the number of days. Every run of three days or more read "accumulated over 1 day", and its middle days counted as missing.

**Verify:** the fixture `tests/fixtures/acis-stndata-piedmont-runs.json` has runs `S M A`, `S M A` and `S M M M A`.

**Evidence:** 2026-12-23, station-rain-run-start: seven stations, 1,216 of 1,216 runs, 729 of them with an `M` inside. 132 amounts have no `S`, 131 of them from 2005 to 2010.

**Status:** active. Related: [G56], [G221].

---

## G319 — The MCP SDK checks no tool arguments; an undeclared name reaches the handler and is dropped

**Trigger:** you add, rename or remove a tool parameter, or you decide what a call with no usable input means.

**Rule:** `inputSchema` is only a description. A name that it does not have arrives in `args`, and no error follows. A tool with a fallback (the default location, an update of details) then answers for something else. `assertPlaceArgumentsDeclared` refuses the place words; every other unknown name is still ignored. A `station` of spaces counts as not given there, because `validateStationId` reads it as omitted: keep the two in step.

**Why:** `get_alerts({city: "Paris"})` answered for the default place, and `save_location({alias, city_name})` answered "Updated Location" at the old place.

**Verify:** `tests/unit/unknown-place-parameter-dispatch.test.ts`. Its list of tools is written out, so a new location tool fails it until it is added.

**Evidence:** 2026-12-23, unknown-place-parameter: both builds live, one after the other. The blank `station` was found by the plan review.

**Status:** active. Related: [G59], [G117].

---

## G320 — An Environment Agency station can publish `lat` and `long` as arrays, each sorted on its own

**Trigger:** you read a position, or any other scalar, from an Environment Agency station; or you sort by a computed distance.

**Rule:** read the position through `stationDistanceKm` (`src/utils/eaGauges.ts`). Never pair `lat[i]` with `long[i]`: each array has its own order. More generally, a comparator must never receive `NaN`: `?? Infinity` does not catch it. `calculateDistance` gave `NaN` at some exact antipodes (rounding) until 2026-12-25; it still does for a position that is not finite, so check a computed distance with `Number.isFinite`.

**Why:** two rows in 3,622 are arrays, where one record joins two sites. The type said `number` and `!= null` let them through. The distance was `NaN`, and one `NaN` put the whole list out of order, so gauges far from it were named as nearest.

**Verify:** `tests/unit/ea-station-distance.test.ts` holds both live shapes (`L2105` Knaresborough, `E85123` Ilfracombe).

**Evidence:** 2026-12-23, partial-gauge-lists: with the whole list read and the old distance, 171 of 475 test points in England had a wrong first gauge.

**Status:** active. Related: [G206], [G208].

---

## G321 — A corrected message can name itself, so a "replaces" rule must leave out the message that it reads

**Trigger:** you decide which of several messages is in force from a field that names another message (an extension, an update, a cancellation).

**Rule:** a message never replaces itself. Compare the issue order as well as the id, and replace only the earlier messages with that id. In SWPC's log, a repeat is the same product and the same `message` text with another `issue_datetime`: compare the text, not the entry. A parser that drops repeats also changes the row count that the live test checks, and the offline gate does not run that test.

**Why:** SWPC corrected two extended warnings by issuing the same serial again, with `Extension to Serial Number` naming that serial. The server read each one as replaced by itself, so the warnings in force left the answer.

- **An extension can be cancelled before it applies.** One from 10:00Z that is cancelled at 07:00Z looks "started" at 11:00Z. Ask three things of the message that removes another: was it issued after that one, does it apply yet, and was it cancelled before it applied. Use one order for all rules: issue time, then the place in the file. (alert-list-checks, 2026-12-24)

**Verify:** `tests/unit/swpc-alerts.test.ts`, with the live messages in `tests/fixtures/swpc-alerts-20261224-corrected.json`.

**Evidence:** 2026-12-24, space-weather-rest-of-today: `WARK05` 2280 and `WARK04` 5472. Over 4,727 clock times of one saved log, v1.100.20 disagreed with a hand-made ledger at 141 and the fix at none.

**Status:** active. Related: [G6], [G203].

---

## G322 — A file can declare UTF-8 and hold Latin-1 bytes, and a repair must never create white space

**Trigger:** an upstream's text shows U+FFFD, or you decode bytes that a declared encoding does not fit.

**Rule:** read the raw bytes before you blame a library. Repair only the bytes that are not valid, because one feed can hold files of both kinds. Never let a repair create a character that a parser reads as white space or a separator: as Latin-1, `0xA0` is a no-break space, and JavaScript's `\s` matches it. Prove it against a real HTTP server, because a string stub is already decoded.

**Why:** SMN Argentina's heat warnings declare UTF-8 and hold a capital `Ñ` as the one byte `0xD1`. The first repair also turned a stray `0xA0` into a space, so one broken CAP reference became two, and the first part ended an unrelated warning: a false all-clear.

**Verify:** `tests/unit/latin1-repair.test.ts`, `tests/unit/national-cap-argentina-encoding.test.ts`, `tests/integration/national-cap-bytes.test.ts`.

**Evidence:** 2026-12-24, argentina-readable-names: SMN files 87148 and 87257; diff review `codex-B1`.

**Status:** active. Related: [G4], [G311].

---

## G323 — An hourly heading can sit above daily forecast rows, and a lower bound must not replace a sure value

**Trigger:** a test of the hourly Open-Meteo forecast; or a "show the highest tier only" rule whose values can be uncertain.

**Rule:** (a) The heading reads the request, but the body falls back to daily rows when `hourly` is absent. Supply the hourly series and check a value that only that table prints. (b) When a value can be a lower bound ("at least 1%"), choose the tier among the sure values, and print each bound beside it. The severe weather section no longer picks a tier (2026-12-25): it prints every chance above 0 ([G375]).

**Why:** (a) a test can pass on the heading over the wrong table. (b) "Hurricane-force winds: at least 1%" hid a sure 85% for tropical storm winds. The change that added the bound was made to stop hiding chances, its own tests passed, and only a drive with every tier filled showed the gap.

**Verify:** `tests/unit/forecast-severe-weather-words.test.ts`, "shows every sure tier below a lower bound of a higher tier".

**Evidence:** 2026-12-24, severe-weather-words: plan review `codex-R5`; test drive, observation 6.

**Status:** active. Related: [G163], [G160].

---

## G324 — A read limit with no write limit can lock a store out of its own file

**Trigger:** a size limit on the read of a file that the server also writes.

**Rule:** compare the largest file that the writer can make with the read limit, indentation included. When a write limit rises or a new field comes, do it again. If the writer can pass the limit, check the size between `JSON.stringify` and the write.

**Why:** `LocationStore` refuses to read more than 16 MiB, and `save()` did not check what it wrote. Two-space indentation can make a compact file about six times larger: a hand-made file of 3 MB became 18 MB on a remove, which reported success, and every later read was refused. The store's own limits allow about 4 MB, so only a hand-made file gets there today.

**Cured for the store, 2026-12-25.** `save()` makes the compact text first and refuses when that is over 16 MiB. It then writes the indented text, or the compact one when the indented one is over the limit or cannot be made: indentation grows with the nesting depth, so a 186 KB file can pass the longest string of V8, and `JSON.stringify` throws a `RangeError`.

**Verify:** `tests/unit/location-store-size-limit.test.ts`. The read limit is in `tests/unit/regular-file.test.ts`.

**Evidence:** 2026-12-24, named-pipe-store-files: plan review and diff review `codex-R1`, test drive observation 2.

**Status:** active. Related: [G235].

---

## G325 — A section can start without calling its service, so a service spy does not show that it did not start

**Trigger:** a test that a refusal comes before the extra sections of an answer start.

**Rule:** spy on the entry point of each section, with the real one behind the spy, as well as on the services. Add a control: the same call, just accepted, starts every section.

**Why:** the storm report and RCC ACIS sections have date rules of their own, and return before any request for a day that has just begun. With the refusal moved below the start of the sections, "no service was called" is still true.

**Verify:** `tests/unit/historical-us-local-days.test.ts`, "is refused before any section or weather request" and the control after it, where all four sections start and neither service is called.

**Evidence:** 2026-12-24, us-past-weather-local-days: plan review `codex-R1`, mutation 5b.

**Status:** active. Related: [G45], [G93].

---

## G326 — The MCP SDK reads the request itself when it is handed no body, past every limit in front of it

**Trigger:** a limit, a check or a refusal that reads `req.body` in front of `StreamableHTTPServerTransport`.

**Rule:** never pass `undefined` to `handleRequest(req, res, body)`. Pass `null` when express parsed nothing. Check `res.closed` before a `Server` is built.

**Why:** with `undefined` the SDK reads the raw stream, so the size limit of `express.json` and every check behind it are passed. Express leaves the body unparsed more often than it seems: `type-is` trims only space and tab from a `Content-Type`, and the SDK trims a no-break space too; `body-parser` skips a request whose socket is no longer readable, as when a client leaves during the token check.

**Verify:** section 19 of `tests/integration/http-app.test.ts`, with a raw socket: byte A0 beside `application/json`, and a close while the token check is held open. Assert that no `Server` was built. An equal count of built and closed ones also passes when one was built for nobody.

**Evidence:** 2026-12-24, http-batch-limit: test drive and diff review `codex-C3` (`5707fb05`, `8c81cf14`).

**Status:** active. Related: [G20].

---

## G327 — A key set that is not a key set throws a subclass, so an outage reads as a bad token

**Trigger:** sorting `jose` errors into "the login server is down" (500) and "the token is wrong" (401).

**Rule:** name `JWKSInvalid` as an outage. Keep `JWKSNoMatchingKey` a 401.

**Why:** `JWKSInvalid` is a subclass, so `constructor === JOSEError` misses it, and only the key set can cause it. An empty set and an unknown `kid` look the same, and a caller controls the `kid`, so that one must not be an outage.

**Verify:** serve `{}` as the key set: the answer is a 500 and the caller is not told to log in again.

**Evidence:** 2026-12-24, http-batch-limit (`40ee69e4`).

**Status:** active.

---

## G328 — The logger reads `LOG_LEVEL` at import and `LOG_PII` on each call

**Trigger:** a test that captures console output or proves what the default logs hold.

**Rule:** save `logger.getLevel()`, call `setLevel(DEBUG)` and restore it; stub `LOG_PII` on its own. For a child process set `LOG_LEVEL` before the start.

**Why:** a stubbed `LOG_LEVEL` changes nothing after the import, so a "no such text" check can pass because the line was never written.

**Verify:** the same test must first find a line that it expects at that level.

**Evidence:** 2026-12-24, http-batch-limit.

**Status:** active. Related: [G41].

---

## G329 — A dead stderr turns every log line into an uncaught exception, in a loop that starves promises but not timers

**Trigger:** a handler of `uncaughtException` or `unhandledRejection` that logs, or a process whose client may close stderr.

**Rule:** keep an `error` listener on `process.stderr`. Arm a shutdown deadline before the first deferred step, never inside a microtask. Do not prove "still up" from a timer.

**Why:** Node's `console` absorbs the first failed write to stderr. Each later one is an uncaught exception, whose handler logs, which fails again: full CPU, SIGTERM ignored, no promise ever continues. Timers still fire, so a timer that prints "still up" also prints during the loop.

**Verify:** `tests/integration/closed-stderr.test.ts`. Tell the deadline's exit from a crash's exit by a mark of its own: both have code 1.

**Evidence:** 2026-12-24, closed-stderr-spin: on v1.100.20, 17 of 70 killed clients left a server at full CPU; on the branch 0 of 122 (`5689b81b`, `6f17ed8b`).

**Status:** active. Related: [G114].

---

## G330 — A 0 in an NWS `precipitationLastHour` is a trace, and the latest report often has no amount at all

**Trigger:** reading or testing the precipitation fields of `api.weather.gov` observations.

**Rule:** show `0` as a trace, and show nothing when the value is absent. Never print a dry hour from either. In a test or a live check, match the rendered station **and** time to the recorded report before comparing.

**Why:** the API turns the METAR groups `P0000` and `60000` (a trace) into `value: 0`; a dry station sends no value (48 of 48 measured). `observations/latest` is often a 5-minute report with no `rawMessage` and no amounts, even while the METAR of that hour reports a trace, and a station ID alone does not say which report is on the screen.

**Verify:** find a report with `P0000` in its `rawMessage` and read its `precipitationLastHour`.

**Evidence:** 2026-12-24, current-conditions-small-faults: KROX 05:35Z; 13 of 14 stations at 06:22Z had a latest report with no amounts. A tiny negative also prints as 0 and is no trace, so test the sign before rounding (diff review `codex-R1`).

**Status:** active. Related: [G4], [G36].

---

## G331 — NWS can answer 200 with an empty station list for a place that it serves

**Trigger:** reading `/gridpoints/{office}/{x},{y}/stations`, or caching what it returned.

**Rule:** treat an empty list as a failure of the product, not as "no station here" and not as a coverage answer. Do not keep it for the 24 hours that a good list gets. When entries are dropped as damaged, keep what the dropped ones said about distance and order: the first entry is "nearest", and removing it moves that meaning to the next one.

**Why:** all points of the Anchorage office (`AER`) returned an empty list through 2026-12-24, with status 200 and valid GeoJSON, while the stations themselves reported as usual.

**Verify:** `tests/unit/` cases with an empty list, a damaged first entry, and a damaged entry before a station with an invalid time zone, each through alerts, current conditions and past weather.

**Evidence:** 2026-12-24, empty-station-list: seen live at Anchorage; diff review `codex-B1` and `codex-B2` (`8a9afa74`).

**Status:** active. Related: [G4].

---

## G332 — The comment of an SPC storm report can hold a rating that its magnitude field lacks

**Trigger:** printing or testing the `F_Scale` field of the SPC preliminary tornado reports.

**Rule:** say only what the field says: with `UNK`, a blank or any other text there is "no rating in the rating field". Never write "not rated".

**Why:** SPC sends `UNK` in the field for nearly every preliminary report, and the free text beside it can already name an EF rating from the survey. "Not rated" would contradict the comment printed on the same line.

**Verify:** read the `Comments` column of a day of `torn.csv` for `EF`, beside its `F_Scale` column.

**Evidence:** 2026-12-24, past-weather-small-faults: all 304 rows of the test drive had `UNK` (`55e22e73`).

**Status:** active. Related: [G4].

---

## G333 — When a success page becomes an error, the safety lines it carried go with it

**Found:** 2026-12-24, noaa-forecast-gaps. **Trigger:** turning an empty or damaged answer into a failure, or rejecting an answer after a check.

**Rule:** list what the old page printed besides its main data (the alert banner, the SPC outlook, the line that says "not an all-clear") and keep each of
them on the error. The plan would have dropped the SPC lines, and the test drive found the discussion and the hazardous weather outlook gone in silence.

**Print the same read that decided the result.** A check that reads the grid once and a render that reads it again can accept a forecast for its rain and
then print none, when the second read fails (diff review DR-3).

**Check the calendar before you use a date.** `Date.parse('2026-02-30T06:00')` rolls to 2 March, and Luxon reads `"12:30"` as a time today: both give a
heading for a day that the source never sent. `isCalendarDate` (`src/utils/noaaForecastPeriod.ts`) is the test.

**A 404 of a request made after the point lookup says nothing about coverage.** Give it a text of its own, and keep the `try` around that request only, or the error for an
empty forecast loses its safety lines (2026-12-26, small-faults-1227).

**Status:** active. Related: [G11], [G45].

---

## G334 — Luxon and `toLocaleString` write in the language of the computer

**Found:** 2026-12-24, host-locale. **Trigger:** formatting a date, a time or a number for an answer, or testing one.

**Rule:** name the locale (`en-US`) at every call. Without it, `12h` gives 24-hour times on a German or British computer, and a language setting that is
not valid turns the answer into an error. A test that compares dates passes on an en-US computer whatever the code does, so run the date tests under
`de_DE` and `en_GB` too.

**A source scan can miss the call that it looks for.** One that strips strings first hides a call inside a template literal, and a comment between the
name and the bracket hides one too. Give the scan a fixture of each form.

**A local `--import` preload needs a file URL,** not a path (codex, plan review).

**Status:** active. **Verify:** `npx vitest run tests/unit/host-locale-calls.test.ts`. Evidence: 169 of 169 answers equal in every language tested, 77
different on the old code under `de_DE`.

---

## G335 — The Environment Agency's `dist` is a square, and a filter at read time needs its own check on a damaged list

**Found:** 2026-12-23, england-gauge-radius. **Trigger:** using a radius parameter of an upstream, or adding a filter after a list was fetched and
checked.

**Rule:** filter by your own unrounded distance at read time, and take every count from the filtered list. Never write that every gauge inside the radius
is listed: the square seems to be measured on the British grid and can miss a station at the edge. When entries of the list could not be read, the check
that accepts the rest must ask what the last filter asks (`usableAfterDrop` in `getStationsNear`), or the new filter turns a damaged list into "none found".

**A row can be readable while the field that decides its eligibility is not.** Count it as unreadable, never as not eligible (`hasUnreadableRiverName`).

**Why:** the corners reach 1.4 times the radius. At York, 68 gauges were counted "within 25 km" when 45 were. At 200 km, one station of 4,254
(`E23361`, 199.44 km) was inside the radius and not sent.

**Status:** active. **Verify:** `npx vitest run tests/unit/river-ea-radius.test.ts`, and the corner rows in `environment-agency-service.test.ts` and
`river-ea-bad-body-dispatch.test.ts`. Related: [G4], [G6], [G208], [G238], [G283], [G320].

---

## G336 — A filter may drop a record only for a value that is known to mean "drop"

**Found:** 2026-12-24, cap-expiry-reading. **Trigger:** a rule that leaves out a warning by its status, its expiry or another published field.

**Rule:** name the values that mean "drop" and count every other value as not loaded. An unknown word, a damaged one, an XML attribute on the element or a
repeated element all read as "not the value I know", and each of them hid a warning. An expiry that names no certain moment (30 February, no time zone)
never ends a warning.

**Two counts overlap when their clocks use different readers.** One warning was in the list and also in "not shown", because one side read its expiry with
`Date.parse` and the other with the strict reader (`src/utils/capTime.ts`). Use one reader for both.

**`JSON.stringify` writes `null` and `undefined` alike in an array,** so a signature built that way merges two copies that differ.

**A replay of recorded 429 answers is not deterministic.** Compare only answers that were HTTP 200.

**The same holds for a value in pieces and for a block that nobody is shown** (2026-12-24, alert-safety-leftovers-2). A `Cancel` split by CDATA is no `Cancel`. A second
`info` in the chosen language is counted while it is in force, on each read. An empty element is no content: the parser gives `<polygon/><geocode/>` as `['']`,
which a test for "not empty" takes for a place.

**"Not English" is not "the other language"** (2026-12-26, norway-floods-without-meteoalarm). A second English block with an absent or repeated language tag counted as the Norwegian one, so the warning could end early. Ask for a block that names another language.

**Status:** active. **Verify:** `npx vitest run --project unit cap`. Related: [G77], [G162], [G239], [G272].

**A reader that filters a list of language blocks hides a damaged one** (2026-12-26, norway-nve-warnings, diff review `codex-B3`). `parseCapDocument` drops an `<info>` with no
element in it, so its end, level and area vanish, and the warning can count as ended. Count the dropped blocks and treat each as unknown. A test of this needs languages with
different ends; with equal ends it cannot fail.

---

## G337 — A warning in a point answer can cover a different place

**Found:** 2026-12-24, cap-remote-islands. **Trigger:** a listed warning at a point is taken as proof that the feed serves the point.

**Rule:** look at the warning's own polygon or text. Mexico lists each warning in force that is drawn elsewhere, a feed with
`polygonSource: 'none'` lists every warning in the country, and near Alert and Sable Island the marine section is not the public feed.

**Evidence:** 2026-12-24, `codex-R1` on the impl plan. Live at Socorro on that day: two warnings listed, both for mainland states.

**Status:** active. Related: [G207].

---

## G338 — A local day is not 24 hours, and it can start at two midnights

**Found:** 2026-12-24, forecast-labels-and-empty-rows. **Trigger:** searching for an event (moonrise, twilight, a high) inside a local date.

**Rule:** the day runs from the earliest instant of its date to the earliest instant of the next date, never "start plus 24 hours" and never one plain
`startOf('day')`. Where midnight comes twice (Havana, the Azores), take the smallest instant from `getPossibleOffsets()`, or the answer changes after the clock does.
Where a date has no midnight (Beirut, Asunción), `startOf('day')` is already right. A test in a zone with a one-hour change can pass by luck: Lord Howe
(30 minutes, 2035-04-01) shows the fault.

**A single missing twilight half is not a polar day or night.** Dawn can fall on this date and dusk on the next. Only both halves missing allow the polar label.

**Evidence:** New York 2026-03-08 gave a moonrise of 9 March, and 2026-11-01 gave none although the moon rose at 11:14 PM. Havana 2026-11-01 missed 12:18 AM (`DR-1`).

**Status:** active. **Verify:** `npx vitest run tests/unit/astronomy.test.ts`. Related: [G297], [G303].

---

## G339 — "More with `detail: full`" counts what `full` shows, not what was received

**Found:** 2026-12-24, forecast-labels-and-empty-rows. **Trigger:** a note that offers more rows at another detail level.

**Rule:** run the same selection that the other level runs, and take the number from its result. An entry that the renderer leaves out is in the received
count and not in the answer (`DR-3`: "all 50 hours" where `full` showed 49). The same holds for a line on why a list ends: "no values" is false when the
row holds a value that the list never prints, such as a gust with no wind speed.

**Status:** active. **Verify:** `npx vitest run tests/unit/forecast-noaa-period-fields.test.ts`. Related: [G226], [G323].

---

## G340 — `error.response` does not tell whether an answer had begun

**Found:** 2026-12-24, reused-connection-reset. **Trigger:** code that decides from an axios error whether a request may be sent again.

**Rule:** look at the request and its socket, not at `error.response`. When a reset cuts a body off, `error.response` is absent; when a plain close does,
it is present; and a status line or header that breaks off sets neither it nor `request.res`. The sure signs of "nothing arrived" are `request.res` absent
**and** the socket's `bytesRead` where it was when the request got the socket (`src/utils/httpDeadline.ts`). A kept socket has a `bytesRead` from its
earlier answers, so compare with a noted value, never with 0. Unknown means "do not send again".

**In tests:** the agents of the seam belong to the module, so the first request to a server that several tests share can be on a reused connection.
Use one server per test. A cancel by the caller reaches axios before the seam, so an integration row cannot lock the seam's own check of it.

**Status:** active. **Verify:** `npx vitest run tests/unit/http-deadline-reused-reset.test.ts tests/integration/http-deadline-reused-reset.test.ts`.
Related: [G114], [G124], [G293].

---

## G341 — An age clamped for display erases which reading is newest

**Found:** 2026-12-24, england-reading-checks (diff review B1). **Trigger:** a sort of readings by an age that was already rounded, clamped to 0 or set
to `null` for the render.

**Rule:** sort on the moment that the source gave, and keep the clamped age for the text only. Two readings ahead of the clock both have the age 0 or
`null`, so the order of the feed decided which one was shown. A reading that names no moment goes last (`-Infinity`), so that the order is the same
whatever stands between two others. Test each such pair in both orders.

**In tests:** a default parameter turns a test's `undefined` into the default, so a case "the field is absent" can test the present field. And a copied
driver keeps the paths of the checkout it was written for: print the commit of each build that it starts, and check that the new words are in one of the
two only (G10).

**Status:** active. **Verify:** `npx vitest run tests/unit/river-ea-reading-checks.test.ts`. Related: [G10], [G162], [G272].

---

## G342 — MeteoAlarm's short Atom list is not the country feed in a smaller size

**Found:** 2026-12-24, meteoalarm-large-feed. **Trigger:** reading `meteoalarm-legacy-atom-<country>` in place of `feeds-<country>`, or a check of the
two against each other.

**What differs:** the list leaves out warnings that start after tomorrow and warnings with no end time, so an empty list is never an all-clear. It answers
406 to a JSON `Accept`. The RSS lists beside it are dead and still answer 200. An entry's Atom `id` is not the CAP `identifier`. An old warning can come back
under a new document link.

**The British list is `united-kingdom` in its address and `:UK` at the end of its Atom `id`,** although the ISO code is `GB` (2026-12-25).

**And the national page:** KNMI's land page can say that there are no warnings while its coast page lists some. Name both, and compare with both.

**Status:** active. **Verify:** `npx vitest run tests/unit/meteoalarm-index.test.ts`. Related: [G6], [G72], [G207], [G336].

---

## G343 — An NWS `next` link is no sign of a cut list

**Found:** 2026-12-24, alert-safety-leftovers. **Trigger:** deciding from `pagination.next` whether an `/alerts` answer is whole.

**Rule:** count the messages. `/alerts?point=` gives at most 500, the newest first, and it sent a `next` link with 23.

**In tests:** give the short fixture a getter for `next` that counts its reads, and expect none (G180): a read that is thrown away changes no answer.

**Status:** active. Related: [G76], [G179], [G180].

---

## G344 — A claim from a simplified outline needs a margin wider than its error, and longitude has its own

**Found:** 2026-12-24, alert-safety-leftovers. **Trigger:** "no zone reaches this point", said from simplified geometry.

**Rule:** measure the largest distance between the table and the source, and make the margin wider than that (1.43 km and 5 km here). Where a box is tested
first, widen it by the margin in latitude, and by the margin over the cosine of the latitude in longitude. Test one point due east or west of an edge
(G269): with north and south points only, a box with no cosine stays green. Pin the margin itself with one point on each side of it.

**Status:** active. **Verify:** `npx vitest run tests/unit/eccc-forecast-zones.test.ts`. Related: [G53], [G207], [G269].

---

## G345 — `fast-xml-parser` trims each piece of a value before it joins them

**Found:** 2026-12-24, alert-safety-leftovers-2. **Trigger:** comparing an XML element with a word, or reading a time from one, with `trimValues: true`.

**Rule:** when the document holds `<![CDATA[` or `<?` from its root element on, parse it a second time with `trimValues: false` and compare the two texts without their
outer space. Where they differ, the value is unreadable. Look from the root on, not in the whole text: 9,583 of 10,285 recorded CAP documents have an
`<?xml-stylesheet` line above the root, and a search of the whole text would parse almost every document twice.

**Lists of numbers are refused, not repaired** (2026-12-29, small-faults-1230c). `3 <![CDATA[8.0]]>` in an FMI value list read as `38.0`, and a length check misses a join
at the end of a list. `parseFmiCoverage` refuses CDATA in its two numeric lists.

**Parameters and polygons are repaired, not dropped** (2026-12-26, cap-split-values). A parameter's value, the name `awareness_level` (no other name) and a polygon take
the text of the second reading, without its outer space, where the two differ by more than the amount of space; the lifecycle fields stay unreadable. A ring recovered so
proves a match and never a miss: an empty polygon stands beside it. A split `awareness_level` leaves an entry of the joined name with no value, or a later green level
takes the place of an orange one.

**One gap is open on purpose** (2026-12-27, no recorded case): an `onset` or `effective` that CDATA splits with a space is still read as a valid time. India's linked polygon file gets the second reading since 2026-12-29 (`parsePolygonTexts`): a ring that only the join closed gave a false ✅.

**Why:** `Can <![CDATA[cel]]>` reads `Cancel` although its text is `Can cel`. The text inside CDATA is not trimmed, so `Can<![CDATA[ cel]]>` keeps its space. A comment
does not split a value; a processing instruction does.

**Status:** active. **Verify:** `npx vitest run tests/unit/cap-parse-split-values.test.ts tests/unit/cap-parse-split-geometry.test.ts tests/unit/alerts-cap-split-ring.test.ts`. Related: [G336].

---

## G346 — Leaving a message out of a list changes what a reference to its identifier means

**Found:** 2026-12-24, alert-safety-leftovers-2 (diff review). **Trigger:** a parser stops making a record for a message that the lifecycle filter used to see: an empty block,
an unreadable field, a new "not a message" rule.

**Rule:** the filter counts messages by identifier to decide whether a bare or partial reference is ambiguous. A message that is left out no longer makes it so, and a
`Cancel` or an `Update` can then end the other message of that identifier. Keep the message as a record that shows nothing and ends nothing
(`statusWithoutContent`, `src/utils/capStatus.ts`). Test the pair: the left-out message, a real warning with one identifier, and a bare `Cancel`.

**Why:** a `Test` with an empty `info`, a wind warning with the same identifier and a bare `Cancel` gave a ✅ where the code before it listed the warning.

**Status:** active. **Verify:** `npx vitest run tests/unit/cap-empty-info-block.test.ts`. Related: [G239], [G336].

---

## G347 — A request counter for a live check must list every host that the source uses

**Found:** 2026-12-24, alert-safety-leftovers-2. **Trigger:** a limit on live requests, kept by counting calls to a source's own host.

**What happened:** PAGASA's index is on `publicalert.pagasa.dost.gov.ph` and its documents are on `src.panahon.gov.ph`. A counter on the first host saw 1 request while
94 documents were read.

**Rule:** count at the socket, for all hosts, and stop there.

**Status:** active. Related: [G207].

---

## G348 — A substitute source in front of a working fallback must meet a stricter rule than the normal source

**Found:** 2026-12-24, empty-station-list-offices. **Trigger:** adding a second source in front of a fallback that already answers (a forecast office's stations in front of the model), and sending its data through the walk of the normal source.

**Rule:** the last resorts of the normal walk (a stale report, a report with no time, one with no temperature) are right only when nothing else can answer. With a fallback behind it, the new source must give a
fresh reading or step aside. Its own reads also need a time limit that leaves the fallback its **whole configured request timeout** and a margin: a fixed reserve below that timeout still cuts a slow answer that
worked before. Test with a fallback that answers just inside its own timeout. Judge the age in milliseconds with a bound on the future side, check that the report names the station that was asked, and accept only known units.

**Why:** with an unlimited walk, one hanging station spent the whole 55 s of the call, so a place that had a model answer before the change got an error after it.

**Status:** active. **Verify:** `npx vitest run tests/unit/noaa-office-stations-budget.test.ts tests/unit/noaa-office-stations.test.ts`. Related: [G200], [G220].

---

## G349 — "None near" may be said only from a list that was read whole

**Found:** 2026-12-24, empty-station-list-offices. **Trigger:** picking near entries from an upstream list whose bad entries are skipped.

**Rule:** the parser returns the good entries and whether every entry could be read. An empty choice from a damaged list is a failure, with its own text, and is not cached.

**Why:** the entry that was skipped can be the near one. Two answers of NWS are joined here (codes, then positions), so a code with no station in the second answer counts as damage too.

**A chosen "nearest" or "newest" makes the same claim** (2026-12-27, singapore-two-hours): when the answer names one entry as the nearest or the newest, a skipped damaged
row can make that false. Refuse the file (`parseNeaTwoHourForecast`). The issue time is not the start of the period either: NEA issues again within one period.

**Status:** active. **Verify:** `npx vitest run tests/unit/noaa-office-stations.test.ts`. Related: [G197].

---

## G350 — A recorded axios answer has no `content-encoding` header

**Found:** 2026-12-24, empty-station-list-offices. **Trigger:** recording at `https.request` under axios and saving `res.headers` when the body has ended.

**Rule:** axios deletes the header when it starts to decompress, so read the first bytes of the saved body (`1f8b` gzip, `78` deflate) in the replay. Check that the replayed answers hold readings before you count them as equal:
two builds that both fail on an unreadable body are equal too.

**Status:** active. **Verify:** none (a rule for recordings). Related: [G207].

---

## G351 — A field that the server adds to an upstream body can also come from upstream

**Found:** 2026-12-24, empty-station-list-offices. **Trigger:** marking a response with an extra field of ours (`officeStation?`) on a type that also describes the raw JSON, and reading that field on every path.

**Rule:** carry provenance in a wrapper that JSON cannot produce (a class tested with `instanceof`, or a separate return value).

**Why:** any top-level member of that name in a normal NWS body could print a false station note, and an empty one threw.

**Status:** active. **Verify:** `npx vitest run tests/unit/noaa-office-stations.test.ts`. Related: [G197].

---

## G352 — Real readings in place of an archive can be the smaller answer

**Found:** 2026-12-24, empty-station-list-offices. **Trigger:** putting station rows in front of an archive that already answers a range of days.

**Rule:** compare what each source gives for the whole range (hours covered under the row limit, and the quantities), not only whether it answers. Test with a range of several days at the station's real report rate.

**Why:** stations that report every 10 minutes fill the 168-row limit in about a day. A five-day question got 33 hours and no precipitation, where the archive had given all 120 hours.

**Status:** active. **Verify:** `npx vitest run tests/unit/noaa-office-stations.test.ts`. Related: [G8].

---

## G353 — A failed exclusion scan can let a package through

**Found:** 2026-12-24, package-contents (diff review). **Trigger:** a release script with `if grep …; then reject; fi`.

**Rule:** only exit status 1 means "no match". `if` exempts the command from `set -e`, so a scan that fails (status 2, a full disk) reads as "nothing found".
Use a form whose failure stops the script (`X=$(awk …)`), or test the status.

**Why:** with the scan's output on a full disk, `scripts/smoke-tarball.sh` went on to install a package that held 578 source maps.

**Status:** active. **Verify:** send the scan's output to `/dev/full` and see that no install follows. Related: [G41].

---

## G354 — An Open-Meteo answer has one UTC offset, the one in force when it is asked

**Found:** 2026-12-24, past-weather-summer-time. **Trigger:** reading `hourly.time` or `daily.time` of any Open-Meteo answer for dates that can be on the
other side of a clock change.

**Rule:** the labels of the whole answer are in one offset, for `timezone=auto` and for an IANA name (`America/Denver`) alike. A change day has 24 rows, with no
gap and no repeat. So a label is the local time only where the date has the offset of today. For past weather, plan the request with `planPastRequest`
(`src/utils/pastClock.ts`): hours in `GMT`, days in periods with a fixed offset (`GMT-6`, `GMT+10:30`), which the API honours.

- **Two equal offsets at the ends of a date do not prove an ordinary day.** Santiago, 6 September 2026, has no midnight: 23 hours, UTC-3 at both ends. Test the
  length too (exactly 24 hours), and that midnight comes once.
- **Rows move by the whole hours of the offset, cut toward zero.** In India, Nepal and Adelaide the row "15:00" is the value of 15:30 or 15:45, all year.
- **A daily value of a 23-hour day covers 24 hours,** so for the first hour of the next day it still holds a forecast (`dropOpenDays`).
- **Daily values cannot be made from the hourly ones:** the API's high and low differ from those of its hours.
- **`tz-lookup` names a wrong zone in some areas** (Yuma, Ciudad Juárez, the Hopi lands, Atikokan, Ceuta: 1,747 towns of GeoNames cities500 have a zone with other
  rules). So our zone only says that a range may need another clock; the zone that the archive names (`getArchiveZone`) decides it and is printed.
- **Node's own zone data can be older than the rules.** See [G359]. The archive's own offset is right on every Node.
- **The parts of an answer move by different amounts.** Hourly rows move by the whole hours of the offset; 15-minute rows, `current.time`, sunrise and sunset by
  the full offset. Every reader that prints a forecast's `hourly.time` goes through `hoursOnPlaceClock` (`src/utils/answerClock.ts`), at each read and never
  before the store.
- **A label cannot tell the two passes of an hour that comes twice.** Choose the start of a list by the instant of the row (`firstHourNotOver`), and test a fresh
  and a stored answer in both passes. `findIndex` gives -1 when no row is left, and row 0 is then the whole ended day: ask first whether the list is over.
- **"Does the offset fit the zone" needs three instants:** the day before the first row, the start and the end of the last day.
- **A corrected label must not be read again in the zone.** `2027-03-14T02:00` in Vancouver prints 3:00 AM on old zone data. Print it as it is.
- **Luxon gives U+202F before AM/PM for the zone `UTC`** and a plain space for a place. A test that normalises spaces cannot see it; for a byte promise compare bytes.
- **A table that is kept for ever needs a fixed offset from a closed year** (`standardOffsetLabel`, for the normals), with the zone of the 2 dp cell that the key names.
  A Node before `2025b` does not know `America/Coyhaique`, so Cochrane's normals are asked for with `GMT-3` there and not `GMT-4`.
- The forecast host answers `start_date` about three months back, so a real answer over the last clock change needs no archive request.
- A test of past weather with fixed dates depends on the season of the computer's clock. Fake `Date`, and run it at a January, a July and two change-day clocks.

This settles the residue in G182's Status line.

**Status:** active; the 6-hour wave ranges of `get_marine_conditions` and the daily values of `get_forecast` stay on the source's clock, by design (the forecast says so).
**Verify:** `npx vitest run tests/unit/past-clock.test.ts tests/unit/historical-summer-time.test.ts tests/unit/answer-clock.test.ts`. Related: [G162], [G182], [G215], [G259], [G338].

---

## G355 — A finite timestamp can describe a day the input never named

**Found:** 2026-12-24, small-faults-1224 (diff review). **Trigger:** `Date.parse` or `new Date` used to decide whether a date from upstream or from a file a
person can edit is real, before a date or a weather statement is printed.

**Rule:** check the form and the calendar first (`isCalendarDate`, `src/utils/noaaForecastPeriod.ts`). For arrays that run side by side, also match the event to
the date of its row. Test with a date that rolls into the next month and with a valid date of another row; a nonsense word tests only that it cannot be read.

**Why:** 30 February becomes 2 March, `"0"` becomes 1 January 2000 and `null` a day in 1969 or 1970. Two such times one day apart read as "the sun stays above
the horizon all day" in Paris.

- **One list of times has several readers.** An hour on 31 November was cured in its heading and still printed `Invalid DateTime` in the snow line and counted as
  1 December in the pressure line. Find every reader of the list, and plant the bad hour with a value in each.
- **For NWS observation times the check is in `isUsableObservationMember` (`src/utils/observationCore.ts`, 2026-12-28).** A new reader of such a time asks that function and has no calendar check of its own.
- **`zonedInstantMs` (`src/utils/noaaForecastPeriod.ts`) is the one reader of a time with a zone,** for NWS reports and G-AIRMET. Do not copy its pattern.

**Status:** active. **Verify:** `npx vitest run tests/unit/forecast-polar-sun.test.ts tests/unit/saved-location-dates.test.ts`. Related: [G272].

---

## G356 — body-parser reports two caller faults without the marks of one

**Found:** 2026-12-24, small-faults-1224 (D11). **Trigger:** deciding from an error's `status` and `type` whether a request that could not be read is the
caller's fault.

**Rule:** mark such errors where the parser raises them (`readJsonBody`, `src/server/httpApp.ts`). Do not loosen `clientErrorStatus` to any error with a 4xx
`status`: an error of our own that carries one would then read as the caller's fault and hide a server fault.

**Why:** a plain body marked `gzip`, `deflate`, `br` or `zstd` gives an error with status 400 and no `type`. A `Content-Type` such as `;application/json` makes
the parser throw a plain `TypeError` with no status, type or code. Both were answered with 500.

- The `handedOn` flag in `readJsonBody` is a defence that no test can turn red: the router catches a later stage's error and never lets it unwind into the parser.

**Status:** active. **Verify:** `npx vitest run tests/integration/http-unreadable-body.test.ts`.

---

## G357 — A US 5-minute report cannot carry an amount, and a special report's amount is not a full hour

**Found:** 2026-12-24, us-rain-now. **Trigger:** reading `precipitationLastHour` (or the 3 and 6 hour fields) of an NWS observation.

**Rule:** test for the key, not for a value, and test it on the row as it came (`readableObservation` deletes a damaged field, and the key with it). An hourly
report whose amount is `null` or damaged is still the newest hourly report: going back to an older hour would show an old amount.

**Why:** a 5-minute report (`provider: "ASOS-HFM"`) has no such key at all (3,281 of 3,281). An airport weather report has it, with a value or `null`.

- A special report's amount counts from the last hourly report, so one at :15 can cover 20 minutes. Never take "the newest report with an amount".
- Two reports in minutes 50 to 59 of one hour: take the larger amount, compared in one unit (the later was larger in all 6 cases).
- No amount is never "dry": the hourly report gave none in 21 % of the wet reports of the survey.
- A mutation of `maxRetries: 0` survives a test that counts attempts under a 2 s budget, because `backoffFitsToolBudget` wants 5 s for a retry. Assert the argument.

- The 3 and 6 hour amounts were seen only in routine hourly reports, one of them sent at minute 48 (KMWN, 2026-12-25).
- `observations/latest` can lag the station's list by about 55 minutes, so the two can name different newest reports.

**Status:** active. **Verify:** `tests/unit/hourly-precipitation.test.ts`, "never goes back to an older hour".

---

## G358 — A river name of the Environment Agency can be no river, and an `mASD` level can have the offset taken off twice

**Found:** 2026-12-24, england-gauges-2. **Trigger:** a filter on `riverName`, or a large negative level in `mASD`.

**Rule:** leave `Groundwater Level` out in `stationRiverName` only: the count, the list, the outside-the-radius sentence and the damaged-list check all read that
function. An array of this name and a member that cannot be read stays unreadable, because that member may be a river. Judge an `mASD` stage against the station's
`datumOffset`, never against a fixed limit in metres, and judge stage measures only: a borehole or a low tide can really be that low.

**Why:** 49 boreholes carry that river name. Three gauges stand at -1.00, -0.99 and -0.79 of their offset; the next lowest of 232 measures at -0.004.

**Also no river** (2026-12-26, england-tidal-stations): `Tide`, `North Sea`, `Irish Sea` and any name that ends in ` Coast` (13 names, 71 stations). `namesNoRiver` holds
them and `stationRiverName` reads it. The name does not prove salt water: Totnes (46155) is under `Tide`, has one `Stage` and stands on the River Dart. Never conclude from the
name that there is no river gauging; say only how the Agency lists the station. A sweep that compares blocks must key by heading **and** position: two gauges are both headed
`River Ouse — Barcombe`.

**Also no level** (2026-12-26, england-unlisted-stations): a record whose `notation` or `stationReference` starts with `DIFF_` is the difference between two gauges (eight at the Thames Barrier), sent as a `Tidal Level` in `m`. Exclude it in `rankReadings`, which every station kind reads; a check in `unnamedLevelMeasures` misses tide stations, boreholes and river gauges. The mark `Tidal Level` does not prove a tide (Teddington Lock Head, above the lock), so write "marked as tidal". **Verify:** `npx vitest run tests/unit/river-ea-marked-tidal.test.ts`

**Status:** active. **Verify:** `tests/unit/river-ea-nearest-groundwater.test.ts`, `tests/unit/river-ea-tidal.test.ts`.

---

## G359 — A zone table must be made and proven with the rules that the server uses, not with those of the Node that runs it

**Found:** 2026-12-24, right-zone. **Trigger:** a new row in `src/utils/zoneRules.ts`, an edit of `src/data/zoneCells.ts` or its generator, or a zone that changed its rules.

**Rule:** after a new row in `zoneRules.ts`, make `src/data/zoneCells.ts` again, and judge zones through `presentZone` on every day, not on samples. Then sweep all towns, old
build against new build, and count right to wrong first; give the sweep the known truth for a rule that its Node does not have.

**Why:** the first table was made and proven with data `2026e`, where Havana, New York and Port-au-Prince look alike. The server gives Havana `-04:00`, so Guantanamo Bay
and five towns in Haiti, which `tz-lookup` calls Havana, went from right to wrong. An independent test drive found it; the builder's sweep could not.

- **Node carries the zone data of its build** (`process.versions.tz`), and the newest can be behind: 22.23.2 has `2026a` (no 2026 change in western Canada or Morocco), 24.24.0
  has `2026e` (not Havana's). A row in `zoneRules.ts` holds the first data version, the offset, the start, and the end when the next change is known.
- **A fixed offset is right for one instant, not for a range.** `guessTimezoneFromCoords` can return `-07:00`. To choose a request for past dates use `zoneNameFromCoords`, since an
  offset hides the clock change; for another day ask `presentZone` with an instant of that day. Known rest: MET Norway keeps one zone for all its samples (own row).
- **An old Node can lack the name itself** (`America/Coyhaique`, data `2025b`): `Intl` then throws a `RangeError`. Check each name with `IANAZone.isValidZone` and let the library answer else.
- **A town is corrected only when GeoNames and the `geo-tz` polygons agree.** The polygons can accept two zones at one point, so "they accept the town's zone" is not
  "they say that ours is wrong". In 112 West Bank towns they accept both clocks. There a town is corrected only when they also reject the zone of today
  (`needsBothSources`), and a sample point where both are accepted counts as worse. The generator never reads `guessTimezoneFromCoords`: a second run would find every town cured. Compare
  by name too: El Paso and Ciudad Juárez have the same rules now and others before 2022.
- Run zone tests on an old and a new Node, and take the zone of an expected text through `presentZone`.

**Status:** active. **Verify:** `npx vitest run tests/unit/zone-cells.test.ts tests/unit/zone-rules.test.ts tests/unit/zone-cells-builder.test.ts`. Related: [G176], [G354].

---

## G360 — A text that names a tool is wrong on most servers, because the default server has six tools

**Found:** 2026-12-24, missing-tool-texts. **Trigger:** writing a text, an error, a description or a test that names another tool.

**Rule:** a sentence that names another tool goes through `toolText` (`src/utils/toolMention.ts`), and a test of such a text sets `ENABLED_TOOLS` in `vi.hoisted`. Filter the server's
own words first and add the user's text (an alias, a configured place) after that: an alias can be `get_alerts`. Leave out the smallest part, and keep the exact list of pieces
that can go locked (`REMOVABLE`), because a whole sentence can take a caution with it.

**Why:** errors sent users of the default server to `save_location`, which it refuses, for months. The test environment runs `basic` too, and 59 tests locked those texts.

**Status:** active. **Verify:** `npx vitest run tests/unit/tool-mention.test.ts tests/unit/tool-mention-default-location.test.ts`. Related: [G173], [G183].

## G361 — "Less than an hour old" does not tell the two passes of a repeated hour apart

**Found:** 2026-12-25, forecast-clock-change (Codex diff review B1). **Trigger:** choosing the first hourly row that is not over, or any filter on the age of a row.

**Rule:** compare the instant of the row with the instant at which the running clock hour began, taken from the local minute. Test one zone with whole hours and one with a half
hour (Adelaide, Broken Hill, St John's), one millisecond before the rollback, at it, and at minutes 29 and 30.

**Why:** hourly rows of a place with a part-hour offset stand on the half hour. When the clocks go back, the last row of the first pass is only 30 minutes old and has the same hour
label, so a list began with it for half an hour.

**Status:** active. **Verify:** `npx vitest run tests/unit/clock-change-review.test.ts`. Related: [G182], [G354].

## G362 — A sweep of towns does not see the country between them

**Found:** 2026-12-25, right-zone (joint test drive J1). **Trigger:** a change in what a zone name means, or in the table that corrects one.

**Rule:** sweep a grid of every point where the library gives that name, compare it with `geo-tz`, and look at what is left by area. A town sweep alone is not proof.

**Why:** the cells cured every town at Guantanamo Bay and in north-west Haiti, and the town sweep said "right to wrong: 0". The airfield and the country between the towns were
still an hour ahead. The grid also found the west of Gonâve island, which nobody had named.

**Status:** active. **Verify:** `npx vitest run tests/unit/timezone-overrides.test.ts`. Related: [G359].

## G363 — A corrected clock is needed at every instant of a range, not only at now

**Found:** 2026-12-25, right-zone (Codex diff review B1, M1). **Trigger:** a range of past dates at a place whose zone rules the running Node does not have.

**Rule:** read the range through `zoneClock` (`src/utils/timezone.ts`), a Luxon zone that asks the rules at each instant. A fixed offset for the whole range hides the older clock
changes; the named zone alone has the old rules. Test with a request date in winter and one in summer, because in one of them the wrong zone can give the right answer by chance.

**Why:** in Havana the corrected offset said that a date had begun, and the plan of the request, the day edges and the row labels still read the named zone. The begun date was refused
one step later, and 1 November 2026 had 25 hours.

**Status:** active. **Verify:** `npx vitest run tests/unit/right-zone-answers.test.ts tests/unit/right-zone-instants.test.ts`. Related: [G354], [G359].

---

## G364 — The archive's last accepted date is a UTC date

**Found:** 2026-12-25, past-weather-today. **Trigger:** a past-weather request whose range ends on a day that has begun at the place and not yet in UTC.

**Rule:** no archive request may name a date after the UTC date (HTTP 400). That includes the one-day zone question (`getArchiveZone`) and each period of a list. Ask for hours in UTC (`utcHoursOf`) and for days up to the UTC date. Keep the caller's own end date for the cut, the `Period` line and the notes. After UTC reaches the date, a clock change can still need the UTC form.

- `tests/helpers/pastArchive.ts` does not refuse such dates. Wrap both transports with a guard, as `historical-today-ahead-of-utc.test.ts` does.
- An empty hour list means "no hour yet" only in the first hour of the day by the clock.

**Status:** active. **Verify:** `npx vitest run tests/unit/historical-today-ahead-of-utc.test.ts`. Related: [G338], [G354].

---

## G365 — The space before AM and PM depends on the Node version

**Found:** 2026-12-25, the first CI run of v1.104.0. **Trigger:** a test that compares a 12-hour time letter by letter.

**Rule:** never write U+202F or a plain space before AM or PM in an expected text. Node 22 and 24 print U+202F, Node 26 prints a plain space. Take the
character from the running Node (`toLocaleString(DateTime.TIME_SIMPLE)`), or make all spaces plain on both sides first (G75).

**Why:** the local gate ran on Node 22 and 24 only, so two such tests passed there and failed on the Node 26 leg of CI. Run changed test files on
Node 26 too before a release push (a `node:26` container with the checkout mounted read-only is enough).

**Status:** active. **Verify:** `npx vitest run tests/unit/clock-change-review.test.ts` on Node 26. Related: [G75].

---

## G366 — Rows left out of a list can bring back the past

**Trigger:** Filtering damaged rows out of an hourly series before the code that looks for "now" in it.

**Rule:** After the filter, "not found" has two meanings: the running row was left out, or the clock is far off. Tell the search how many rows were left out. Take the first row at or after now; when there is none and now is no further past the last row than the rows left out (plus one for a clock change), the list is over. Never fall back to row 0.

**Why:** `Math.max(0, findIndex(…))` was right while every hour was present. With the last hour of the day gone, it printed 23 hours that were over as a forecast.

**Verify:** `tests/unit/air-quality-unreadable-time.test.ts`, "the start of the list when the running hour is missing"; `air-quality-forecast-start.test.ts` pins the wrong-clock case.

**Evidence:** 2026-12-25, plan review `codex-R2`. Relates to G354.

**Status:** Active.

---

## G367 — A safety level that reads the caller's filter can be switched to SAFE by the caller

**Trigger:** A verdict, band or all-clear computed from a list that a request parameter (radius, window, limit, minimum) has cut.

**Rule:** Give the verdict its own scope, never narrower than what its words claim, and let the parameter shape the list only. Everything the verdict rests on goes with it: the upstream query, the coverage and the failure check. When the verdict comes from something that the list leaves out, name it. To cut the list, compare in the same way as the source of the list: the same number, not a `Date` made from it (a `Date` drops the fraction of a millisecond), and only on the limit that is really narrower. A limit that equals the band's edge must also use the printed number: with a radius of exactly 50, a strike at 50.04 km was cut, although it prints as 50.0 km and is ELEVATED (lightning-reader-faults, 2026-12-25).

**Why:** `get_lightning_activity` with `timeWindow: 5` said SAFE with a strike 3 km away and 6 minutes ago, and with `radius: 2` it did not even listen for it. The usual advice is to wait 30 minutes after the last thunder, and the ELEVATED band ends at 50 km.

**Verify:** `npx vitest run tests/unit/lightning-level-scope.test.ts tests/unit/lightning-level-scope-service.test.ts`. Set `SAFETY_LOOKBACK_MINUTES` to 5, or let the circle be the radius: both files must go red.

**Evidence:** 2026-12-25, lightning-recent-strikes; the cutoff is plan review `codex-R1`. Relates to G309.

**Status:** Active.

---

## G368 — One equal offset does not prove that two zones have the same rules

**Trigger:** a zone that Node cannot read is replaced by a guess, for a list of hours, a stored answer, or anything else that covers more than one instant.

**Rule:** test the guess on both sides of the next clock change of each zone, not only now. Use one function for every reader of the answer (`clockZoneOfAnswer`): the rows, the heat line
that is fetched on its own, and the count of midnights. Compare an offset at the instant at which it was in force: for a stored answer that is its time of receipt, not the time of the read.

**Why:** Santiago and Coyhaique have the same offset in summer. At 03:00Z on 4 April 2027 it is midnight in Coyhaique and 11 PM of the day before in Santiago. With the guess,
the hourly list had 11 PM twice and every later row an hour early, although the labels of the answer were right. In winter a stored answer kept yesterday for an hour. And when only
the rows got the right clock, the heat line below them in Delhi named another half hour.

**Verify:** `npx vitest run tests/unit/clock-zone-of-answer.test.ts tests/unit/unknown-zone-answers.test.ts`. Take out the `America/Coyhaique` test in `clockZoneOfAnswer`: both files must go red.

**Evidence:** 2026-12-25, zone-forecast-faults, plan review `codex-R1` to `codex-R3`, with planted answers. On that day Open-Meteo itself still said `America/Santiago` for Coyhaique and
Cochrane, a name that every Node knows, so this code did not run there yet. Relates to [G292], [G297], [G354].

---

## G369 — Rounding a value for its label can change which row wins a tie

**Trigger:** A selector asks a display helper whether a row has a label, and the helper starts to make labels from the rounded number.

**Rule:** Check every caller before you change the helper. Decide the choice on the raw value and on what the publisher sent, and use the rounded number for the words only.

**Why:** In `restOfTodayKp`, on a tie, a row with storm words wins over an earlier row without. With words from the rounded number, an earlier Kp of 4.996 gets G1 of its own, so a later row at 4.996 with a published G2 no longer wins, and the answer names a lower storm level.

**Verify:** `npx vitest run tests/unit/space-weather.test.ts -t 'wins a tie'`. Put the test on `gWordsForRow` back in the tie clause: it must go red.

**Evidence:** 2026-12-25, lightning-reader-faults, plan review `codex-R1`. Relates to G13 and G69.

**Status:** Active.

---

## G370 — An HTTP 200 with an empty list does not prove that Google's alerts cover a country

**Trigger:** deciding from a live lookup whether the Google Weather alerts serve a country, or whether a new national feed takes a source away from
the users who have a key.

**Rule:** ask two places in the country, and with them one place that is surely served and one that is surely not. Then read Google's coverage page.
A 404 for both places and no mark on the page: not served. A 200 that the page contradicts is **in doubt**, not served and not unserved. A country in
doubt gets no national feed that can take its place, because a national feed is final and Google is then never asked.

**Why:** the national feed wins by country. If its list is known to be incomplete and Google did have the warning, the new feed hides it.

**Verify:** the lookup goes through `dist/config/envFile.js` and `GoogleWeatherService`, never with a printed URL or error.

**Evidence:** 2026-12-25, more-national-warnings, six lookups: Sydney covered, the open Pacific not; Cairo and Aswan not covered (and, in three more, Yaoundé and Garoua); Santo Domingo and
Punta Cana covered with no alert, although the page marks no alerts for the Dominican Republic, Egypt or Cameroon. Egypt was added, the
Dominican Republic was not.

**Update 2026-12-26 (dominican-warnings):** a country in doubt can have a national feed when both sources are asked and both are shown (`GOOGLE_UNCONFIRMED_COUNTRIES`).

**Status:** active. Related: [G28], [G47], [G279].

---

## G371 — A word that says "over" is a claim: ask the message for proof

**Trigger:** Leaving out, hiding or not counting a warning because of one field that says it has ended or needs no action (CAP `responseType` `AllClear`, a status, an urgency of `Past`).

**Rule:** Do not hide a warning on the word alone. Ask the rest of the message for proof. For MeteoAlarm an `AllClear` hides an entry only when it names an earlier message (`namesEarlierMessage`) and its `expires` is not after its own `sent`; compare the moments through `capInstantMs`, never the texts, and a time that names no certain moment proves nothing. Without proof the entry is listed. A reference counts only when it can name an earlier message: it has a sender, and another identifier than the message or the same one with a `sent` that is certainly earlier. `none`, a bare identifier and the message's own triple, in any time zone, prove nothing. Do not write an exception for one publisher: the next one with the habit would be hidden again. Do not read the reference alone, or `msgType`: Iceland's updates name an earlier message and are warnings. Do not carry the rule for the times to another feed without its own evidence: the Philippine and Solomon Islands all-clears run on for hours after `sent`.
**The national CAP feeds have the other half of the rule.** There an `AllClear` that names an earlier message is an end and stays hidden, uncounted. One that names none is not shown and counts as not loaded while it would be in force (`countFirstAllClears`), so no ✅. The two readers differ because the evidence does: MeteoAlarm's colour says that the entry is a warning, so it can be listed; a first national `AllClear` can be a new warning (Eswatini, Vanuatu) or a true end (Solomon Islands), and no field tells which. Ask this of every text of the message, not only of the one that would be shown: with two texts in one language the first can expire while the second is in force (`countOtherCapBlocks`). Before a feed is added, read its `AllClear` messages with and without a reference.

**Why:** Some publishers put the word on every message. The Icelandic Meteorological Office marks all its warnings `AllClear`, so from v1.74.24 to v1.107.0 `get_alerts` gave a ✅ for Iceland with gale and blizzard warnings in force.

**Verify:** `npx vitest run --project unit tests/unit/meteoalarm-all-clear-warnings.test.ts`. Let `AllClear` alone hide an entry: it must go red. For the national feeds `tests/unit/national-cap-first-all-clear.test.ts`: leave `firstAllClear` out of `unavailableAt`, and it must go red. For what counts as a reference `tests/unit/cap-names-earlier-message.test.ts`: test only that the list of references is not empty, and it must go red.

**Evidence:** 2026-12-25, iceland-warnings. Of 21,094 saved MeteoAlarm entries (some saved twice), only Iceland's 15 change, from left out to listed; all 20 German cancellations in yellow or orange stay left out. The same day, first-allclear-warning (`f6922601`), a replay of the saved national histories: a count line for 3.7 hours in 801 days for the Solomon Islands (two messages, always beside a listed warning), none for the 25 other shipped feeds; of the feeds that do not ship, Eswatini 80.8 hours and Vanuatu 5.7. Relates to G4, G239, G240, G277. Later that day, alert-list-order: a review of first-allclear-warning made a document that names only itself, and the answer was a ✅ in both tools. None of 107 saved national `AllClear` documents has the shape. The review of that work found the second text: two `AllClear` texts, the first ended, and the ✅ came back. No saved document has two texts in one language.

**Status:** Active.

## G372 — A CAP severity is the publisher's own scale: where the feed has a level of its own, order by that

**Trigger:** Ordering, cutting or ranking a list of warnings by CAP `severity`, for a feed that also gives a colour or a level; or proving such an order with saved lists.

**Rule:** Order by the feed's own level first, and use the severity only within it (`compareByColourThenSeverity` for MeteoAlarm). An entry with no readable level takes a rank from its severity, and never one below the lowest warning level. Count the "By severity" line in the severity order, or it reads "Severe, Minor, Moderate". A severity that is left out below a cut must still be named (`remainderNote`), because a yellow `Extreme` now stands behind an orange `Minor`.
**Measure on a storm day, and in the shape that the server reads.** Quiet lists show one colour for each severity in every country, so they prove nothing. MeteoAlarm's Atom list has one entry for each area; the JSON feed has one for each message. A count of Atom entries is not a count of warnings in an answer.

**Why:** Severity means something else in each country, and not even one thing in one country. Germany's yellow is `Minor`, most others' is `Moderate`. In a storm Israel used `Minor` for yellow and for orange warnings at one moment. By severity and then expiry, the yellow ones that end first push the orange ones down, and out of a list that is cut at 10 or 25.

**Verify:** `npx vitest run --project unit tests/unit/meteoalarm-colour-order.test.ts`. Sort with `compareBySeverityThenExpiry`, or put the severity before the colour: it must go red.

**Evidence:** 2026-12-25, alert-list-order. MeteoAlarm's archived Atom list for Israel of 14 January 2026: 221 entries, but 16 messages. Counted by area, 10 yellow ones stood in the first 25 at 2026-01-13T03:35:57Z, and 27 of the 42 orange ones did not. As messages, at most 8 were in force at one time, so no answer of that storm was cut; only the order was wrong. 63 saved JSON lists at three moments each: every answer is equal under both orders. Relates to G10, G32, G117, G239.

**Status:** Active.

---

## G373 — MET Norway's list: its times say when the list was made, and an end arrives as a green `Update`

**Trigger:** Reading MetAlerts 2.0 (`api.met.no/weatherapi/metalerts`): caching it, printing a time from it, or deciding which of its entries are in force.

**Rule:** `lastChange` and `Last-Modified` are the time at which the list was **made**, not the time of the last change to a warning. Print it as the time of the list, never as a time of issue; the GeoJSON has no time of issue, and the identifier is not one. Decide "in force" by the colour (`awareness_level`, else `riskMatrixColor`), never by `severity` or by the word `Cancel`: only green (or a test word) ends a warning, and a `Cancel` with another level stays in force, counted, and marked `(sent as a cancellation)`. The interval is on the feature (`when.interval`), not in `properties`, and `eventEndingTime` is often missing.

**Why:** An ended warning stays in the list as a green `Update`, and it keeps the severity of the warning that it ends, `Severe` too. By severity it would be listed as in force, and by `type` alone it would never end: no `Cancel` was seen. The other way round, a yellow warning in force can have the severity `Severe`, so the mark follows the colour too ([G372]). A conditional request after `Expires` (50 s to 2 min) mostly gets a 200 with a new time and the same warnings.

**Verify:** `npx vitest run --project unit tests/unit/met-alerts-match.test.ts tests/unit/met-alerts-service.test.ts`. Let the severity decide in `stateOf` (`src/utils/metAlertsMatch.ts`): the row "green with the severity Severe" must go red. Let `Cancel` end an entry there: the row "the type Cancel" must go red.

**Evidence:** 2026-12-25, arctic-warnings. The 30-day list: 568 entries, 13 of them green, all `Update` with "This warning is cancelled" or "The warning is downgraded", one with `Severe`; no `Cancel`; `eventEndingTime` absent on 226. A gale warning for the sea area A5 went from yellow to green between 21:39 and 22:11 UTC. Relates to [G43], [G336], [G371], [G372].

**The normal age of the list:** with our hold of 30 minutes, `lastChange` is normally under 31 minutes old, so over 3 hours means that the list is no longer renewed.

**Status:** Active.

---

## G374 — A closing mqtt.js client still counts as connected, and `end(false)` has no limit

**Trigger:** code that calls `end` on an mqtt.js client, waits for its `close`, or decides from a connected flag whether the feed is watched.

**Rule:** Ask `client.disconnecting` beside the connected flag: a query must not start on a closing connection, and a closing one backs no coverage. Bound `end(false)` with a ref'd timer, then force it with `client.stream.destroy()` and take the stream's `close` as the end. Three traps:
- A second `end(true)` does nothing. The client is `disconnecting` already, so it calls back and leaves the socket open.
- To see that the close is past, read `client.connected === false`, not `stream.closed`. Over TCP `closed` is true a moment before mqtt.js has handled the `close`.
- A WebSocket that failed on a bad frame is `destroyed` already, so `destroy()` does nothing and its `close` can come 30 s later. It needs a second, short timer, and the service's `error` and `close` handlers must then ignore a client that is no longer its own.

**Why:** `end(false)` waits for the answer to every open SUBSCRIBE (`outgoingEmpty`), and then for the broker to close its half. If the broker closes while a SUBSCRIBE is open, it never calls back. The shutdown then ran into its 1.5 s limit and exited 1.

**Verify:** `npx vitest run --project integration tests/integration/lightning-disconnect-bound.test.ts`. Remove `stream.destroy()`, or the second timer, in `disconnect()` of `src/services/blitzortung.ts`: it must go red. Run it again when `mqtt` moves.

**Evidence:** 2026-12-25, mqtt 5.18.0 and loopback brokers: over 11 s before, about 250 ms after, about 300 ms for the failed WebSocket.

**Status:** active. Related: [G20], [G44], [G114], [G124], [G314], [G315].

---

## G375 — A "highest only" display of chances hides the likely one, and cumulative shares lose a half when subtracted

**Trigger:** showing one of several chances or shares that belong together: wind tiers, drought categories.

**Rule:** print each one above the limit, strongest first. A share that comes from subtracting two cumulative values is cleaned of binary noise (`Math.round(x * 1e6) / 1e6`) before it is rounded for display.

**Why:** a 1% chance of hurricane-force winds hid an 85% chance of tropical storm winds, and "22% in D2" said nothing of the D1 share. `1.40 - 0.90` gives 0.4999…, so a category with exactly 0.50% was not printed.

**Verify:** `tests/unit/forecast-severe-weather-tiers.test.ts`, `tests/unit/drought-monitor.test.ts`.

**Evidence:** 2026-12-25, severe-wind-tiers; diff review `codex-B1`.

**Status:** active. Related: [G323], [G163].

## G376 — Census never answers a place name, and Nominatim can answer a town's name with a river

**Trigger:** reasoning about which provider chose a `city_name`, planting a geocoder answer, or testing a query for "has a digit or a comma" before it is sent somewhere.

**Rule:** expect Nominatim to choose nearly every bare name. Do not take its first result for a town, and do not take a missing "same name" line for a unique name. A check that decides where a query is sent reads digits and commas of every script (`\p{Nd}`, U+FF0C, U+060C, U+3001 and the like), not only ASCII.

**Why:** Census matches street addresses only: 11 of 11 place names came back empty (2026-12-25). `Río Grande` gave 29.7443, -102.6747, a point on the river with no Open-Meteo town within 50 km. *Likely, not confirmed:* the winner is the river itself. And `SW１A` passed an ASCII check, so an address went to a geocoder that the documents say it does not reach.

**Verify:** `tests/unit/other-places.test.ts`, `tests/unit/other-places-lookup.test.ts`.

**Evidence:** 2026-12-25, ambiguous-place-names; diff review `codex-B1`.

**Status:** active. Related: [G48], [G189].

## G377 — Neither warning list for Norway is the whole country

**Trigger:** reading warnings for Norway from one source, or giving an all-clear from one.

**Rule:** read MeteoAlarm and MET Norway's MetAlerts together. Compare by CAP identifier, never by area name, and show an entry that has no identifier. A ✅ needs both lists.

**Why:** MeteoAlarm can lack a warning that MET Norway issued. MetAlerts never has NVE's floods, and those can come without an outline.

**Evidence:** 21 February 2025, 08:35 UTC: MeteoAlarm's short list lacked three ice warnings on land (Oslo, Hamar, Vardø). The full feed of that day is not archived.

**Verify:** `tests/unit/alerts-norway-point.test.ts`, the "21 February 2025" rows.

**Status:** active. Related: [G207], [G373].

**MeteoAlarm has NVE's floods, not its landslides** (2026-12-26): 7 of 7 floods and 0 of 5 landslide warnings of the recorded days were in its list.

**When MeteoAlarm fails, NVE itself is a third source** (2026-12-26, norway-floods-without-meteoalarm): its floods are then read from NVE, and never beside a MeteoAlarm list that was read, or each one stands twice.

## G378 — A CAP parser can lose the evidence that an outline was incomplete

**Trigger:** using parsed CAP areas to decide that a warning is elsewhere.

**Rule:** keep the presence of unreadable areas and polygons, and of a `circle`, through the parse (`keepUnusableAreas`). Readable rings prove a match. A miss proves exclusion only when every published part was usable.

**Why:** filtering out a bad polygon or area leaves a smaller outline that looks complete. A circle beside a polygon was ignored, so a warning whose circle held the point was listed as elsewhere.

**The national feeds with `polygonSource: 'inline'` and India's linked file keep the evidence too** (2026-12-27). An area with no polygon, or a circle, beside a polygon makes the outline partial. A ring that encloses no area does **not** on the national feeds: 11 of 104 recorded Indonesian documents have such a sliver, and each would be listed for the whole country. Two blocks in one language that differ only in an unreadable part are no longer copies, so the second counts as not loaded. Check a feed's circles before you set `polygonSource: 'inline'`.

**Count the shapes in the raw text, not only under the element that you read.** In India's linked file a polygon or circle inside another element, or a `<Polygon>`, was passed over beside a good polygon, and the drawing looked whole (2026-12-29). The parser takes a name off at its first colon and its validator accepts `<:polygon>`, `<a::circle>` and `<a:b:polygon>`, so the count must see a shape name between any two colons, and it is compared with the polygons of the file before a repair adds one.

**A test for "has content" is not a test for "can be ignored":** a block with only a circle or an unreadable polygon says nothing to show, but it can be over the point (`holdsUnreadShape`).

**Verify:** `tests/unit/meteoalarm-outlines.test.ts`.

**Evidence:** 2026-12-25, norway-point-warnings: plan review `codex-R1`, diff review `codex-B2`.

**Status:** active. Related: [G8], [G197].

## G379 — A MeteoAlarm event may not name the hazard

**Trigger:** showing or comparing `event` from a MeteoAlarm feed.

**Rule:** read the name through `eventName` (`src/services/meteoalarm.ts`). It takes the word of `awareness_type` when the event is absent, `no text`, a code or only the colour.

**Why:** Romania publishes a code, Luxembourg `no text`, Greece only the colour (`Yellow Warning`), so the heading said nothing about the danger.

**Verify:** `git grep -n 'function eventName' src/services/meteoalarm.ts`.

**Evidence:** 2026-12-25, norway-fallback-and-event-names: `awareness_type` was in all 10,346 recorded blocks.

**Status:** active. Related: [G8].

## G380 — A parked section can time out before the forecast handoff

**Trigger:** a fake-clock test holds a section of `get_forecast` open past a MET Norway win.

**Rule:** enter with 10 s of budget left, and assert that the handler is still pending when the late provider answers. Watch the handler's own promise, attached before the clock moves, and run a control in which the section ends too early.

**Why:** solar gives up at 12 s, and on a full budget the handoff is at 47 s. The section is long over by then, so the test passes without testing the order.

**Verify:** `git grep -n 'forecastWithLeft' tests/unit/forecast-metno-handoff.test.ts`.

**Evidence:** 2026-12-25, small-faults-1226: plan review `codex-R2`; diff review `DR-1`, where the check watched the helper's promise and could never fail.

**Status:** active. Related: [G323].

## G381 — A published outline can miss the town that its own area names

**Trigger:** calling a warning "elsewhere" because the point is outside its outline.

**Rule:** require a complete outline and a margin (`nearKm`), and test uncertain before near.

**Why:** Haparanda lies 0.9 km outside the outline of its own warning, Chur 0.3 km. In Norway Kristiansand lies 0.2 km outside a gale, Oslo 0.3 km outside a rain warning and Haugesund 4.1 km outside a coastal gale;
Bergen, 7.9 km away, is not reached. The national feeds had the same gap: Wellington (2.03 km), Medan (1.33 km), Nelson (1.23 km) and Riohacha (0.97 km) lay just outside the area
of a recorded warning, and that warning alone gave a ✅ there (2026-12-27).

**A new kind in the first group needs a display limit of its own.** With one shared limit, near warnings pushed a red one drawn over the point into the count (2026-12-26, diff review `codex-B1`).

**Verify:** `tests/unit/alerts-point-outlines.test.ts`, `tests/unit/alerts-norway-point.test.ts`, `tests/unit/alerts-national-cap-near-outline.test.ts`.

**Evidence:** 2026-12-25, point-warnings-more-countries: recorded feeds of Sweden and Switzerland; plan review `codex-R1`.

**Status:** active. Related: [G256], [G344], [G378].
## G382 — NVE's avalanche service fills a day without a rating with a row that looks like data

**Trigger:** reading `DangerLevel` from NVE's avalanche forecast.

**Rule:** level `"0"` with id 0 is never a level and never "no danger". The region's type decides the text. Match a point to a region with `placeOf`, not `pointInRing`. Check that a ring closes before its area is used to exclude a point: a cut outline reads as a whole, smaller one.

**Why:** the row has "No Rating" and a `PublishTime` that is the start of the day, not a time of issue. The same row stands for summer, for a type B region (rated only at level 4 or 5) and for a rating not yet published. An unknown region number gives HTTP 500, and a point outside all regions gives `null`. `pointInRing` misses midpoints of sloping shared edges (regions 3002 and 3003).

**Verify:** `tests/unit/avalanche-forecast.test.ts`.

**Evidence:** 2026-12-26, avalanche-warnings: 28 requests in the design, plan review `codex-R1` and `codex-R2`. NVE misspells the field `TriggerSenitivityPropagationDestuctiveSizeText`.

**Status:** active. Related: [G8], [G378].

## G383 — A quiet source can deny the other source's alert

**Trigger:** showing two alert sources in one answer.

**Rule:** scope the empty line of each source to its own list ("No active warning found in INDOMET's feed"), and keep it free of "for this point" and "nationwide".

**Why:** with INDOMET empty and a Google alert below it, the answer would have said "no active warnings nationwide" above that alert.

**Verify:** `git grep -n scopeEmptyAnswerToFeed src`.

**Evidence:** 2026-12-26, dominican-warnings: plan review `codex-R1`.

**Status:** active. Related: [G370].

## G384 — The NWS map service answers 0 outside its grid, and its unit text is wrong

**Trigger:** reading `ndgd_smoke_*` (an ArcGIS ImageServer) at a point.

**Rule:** the values are kg/m³ (times 1e9 is μg/m³), whatever the service text says. Never print a 0 and never read it as no smoke. `Values[i]` belongs to `features[i]`, and the list is not in time order.

**Why:** London and San Juan answer a plain 0. A point outside every raster (Midway Atoll) gives HTTP 200 with empty lists, and an error body can come with HTTP 200 too.

**Verify:** `tests/unit/smoke-forecast.test.ts`.

**Evidence:** 2026-12-26, smoke-forecasts: live answers.

**Status:** active.

## G385 — A fast section can print an hour that ended while another request ran

**Trigger:** a section with "now" in it, fetched beside the main request.

**Rule:** fetch beside the main request, and make the text after the handler's last wait, with one clock.

The section can keep its arrival clock for its own classification; only the text needs the late clock (`aqhiSection.ts`). A test must hold a *different* service across the
boundary, or a clock read too early stays green.

**Why:** a text made at 19:59:59 names the hour that is over at 20:00:01, when the answer leaves.

**Verify:** `tests/unit/air-quality-smoke.test.ts`.

**Evidence:** 2026-12-26, smoke-forecasts: plan review `codex-R1`.

**Status:** active.

---

## G386 — NVE's height codes: `ExposedHeight1` is the upper height, and code 3 is not safe to read

**Trigger:** reading `ExposedHeightFill`, `ExposedHeight1` or `ExposedHeight2` from NVE's avalanche forecast.

**Rule:** code 1 is above H1, 2 is below H1, 4 is between H2 and H1. With 1 and 2, H2 is 0 or a leftover equal to H1; any other
H2 contradicts the code, so no height is shown. Code 3 is not decoded. A bad code never drops the problem, only its height.

**Why:** code 3 is documented as "above H1 and below H2", but the bulletin of Indre Fjordane for 2024-03-13 used it for the band between.
It is 2 of 6,270 problems, winters 2018 to 2026.

**Verify:** `tests/unit/avalanche-forecast.test.ts` and `tests/unit/avalanche-section.test.ts`. Related: [G298], [G382].

---

## G387 — An approximate factor before a ceiling can add a whole step at an exact limit

**Trigger:** converting a unit and then rounding up or down to a step.

**Rule:** use the exact ratio (`metres * 100 / 3048`), not a rounded factor (`metres * 3.28084`).

**Why:** 762 m is exactly 2,500 ft. The rounded factor gives 2,500.00008, and a ceiling to the next hundred printed 2,600 ft.

**Verify:** the rows for 762, 1,524 and 2,286 m in `tests/unit/avalanche-section.test.ts`.

---

## G388 — A script with relative paths edits whatever checkout the shell is in

**Trigger:** a script that edits files of a second clone or worktree.

**Rule:** give it the clone as an absolute path, and let it stop when that path is not there.

**Why:** a shell can go back to its first directory between two commands. On 2026-12-26 a documentation script for a clone edited four files
of the primary checkout. Nothing was committed, because the primary has to be clean before each push.

**Verify:** `git status --short` in every checkout that the script must not touch.

---

## G389 — A port from `listen(0)` can be given to the next program that asks, before the test checks it

**Trigger:** a test that takes a free port, releases it, and hands it to a child process or checks later that it is still free.

**Rule:** use `freePort` of `tests/helpers/freePort.ts`. It draws from 20000-29999, which no system hands out by itself, and proves each port by binding it.

**Why:** the test files run in parallel, and each `listen(0)` and each outgoing connection takes a port of the same range. With other servers coming and going, 32 of 600
released ports were taken within 1.5 s; from 20000-29999, 0 of 600.

**Verify:** `grep -rn 'listen(0' tests/integration` shows only servers that keep their port.

**Evidence:** 2026-12-26, `http-entry.test.ts` ("leaves the port free") red once in a review and once in CI of v1.116.0, on two different rows.

**Status:** active. Related: [G41].

---

## G390 — NVE's date range selects landslide warnings by their start, so a request from today misses one in force

**Trigger:** a request to NVE's landslide CAP feed, or an answer that says none is in force.

**Rule:** ask from yesterday, in Norwegian calendar days, and judge each document by its own times. Name an entry that cannot be read.

**Why:** a warning runs to 06:59 local time, so one in force in the night started the day before. The English text can be older than the Norwegian one and name a smaller
area. NVE deletes old versions of its service without notice.

**The flood feed is the same service with the same rule** (2026-12-26): only the path and the feed's own link differ.

**Verify:** `tests/unit/landslide-warnings.test.ts`, `tests/unit/landslide-service.test.ts`.

**Evidence:** 2026-12-26, norway-nve-warnings: the recorded feed of October 2025.

**Status:** active. Related: [G377].

---

## G391 — A JSON feed can carry an XML escape as text

**Trigger:** `&amp;` in an answer, for example Greece's `East Sterea &amp; Evvoia`.

**Rule:** decode `&amp;` only, once, on the record and not on the raw `info`, so that matching reads what it read before. A list that then holds one name twice names it once.

**Why:** a loop would also change `&amp;amp;`, and an entity decoder could make Markdown structure.

**Verify:** `tests/unit/meteoalarm-doubled-ampersand.test.ts`. Replay each feed with the escape added against the clean feed on the old build.

**Evidence:** 2026-12-26, small-faults-1227.

**Status:** active. Related: [G116], [G203].

---

## G392 — A daily row with sun times alone is not listed

**Trigger:** a test body for the daily Open-Meteo list with more than one day.

**Rule:** give every day a temperature, pass `days`, and assert the number of sun lines. Filter on `**Sun`, because the clock-change note also has the word "Sunset".

**Why:** the list ends at the last day with a value, and sun times do not count as one. A "no label" row can then pass because its day is missing.

**Status:** active. **Verify:** `npx vitest run tests/unit/forecast-polar-sun.test.ts`.

---

## G393 — NWPS `primary` is not always the stage

**Trigger:** reading an NWPS status, series point or flood level.

**Rule:** name each number by its own unit (`readNwps`, `readSeriesPoint`), for the observation, the forecast and each series apart. Compare stage with stages and flow with flows. -9999 in `stage` says nothing about `flow`, and a flow level of 0 is none. "Could not be compared" is not "below action": say it at the row.

**Why:** 122 of 13,049 gauges send flow first and nine mix the orders. A flow in kcfs read as feet gave a false MINOR at SKOM1 and hid the levels of AUBW1.

**Verify:** `npx vitest run tests/unit/river-flow-first.test.ts tests/unit/nwps-reading.test.ts`.

**Evidence:** 2026-12-26, nwps-flow-first-gauges.

**Status:** active. Related: [G56], [G242], [G355].

---

## G394 — Hub'Eau: a 206 is a good page, and a level near zero can stand beside one at sea level

**Trigger:** reading Hub'Eau Hydrométrie (`hubeau.ts`, `hubeauGauges.ts`).

**Rule:** HTTP 206 means that there are more pages, not a failure; with the newest rows first, the cut loses only the oldest. Level is in mm and flow in l/s: divide once, in the parser. Say "on the station's own scale", never "above gauge zero" and never a depth. Ask by station code and drop a row with no station.

**Why:** at Paris the lock gauge at Pont des Invalides gives 26,808 mm above sea level and Austerlitz gives 1,023 mm, and no field tells them apart. Each flow comes twice, once for the station and once for its site (`code_station: null`). One gauge can be in two services: the Hub'Eau list has a Rhine station at Kehl, in Germany, where PEGELONLINE answers.

**Verify:** `npx vitest run tests/unit/hubeau-gauges.test.ts tests/unit/hubeau-service.test.ts`.

**Evidence:** 2026-12-26 and 27, france-river-gauges. Martinique had 2,696 rows for a page of 2,000.

**Status:** active. Related: [G4], [G7], [G208].

---

## G395 — Environment Agency rain gauges can share a `stationReference`

**Trigger:** naming, caching or requesting a rain gauge of the Environment Agency (`eaRainfall`).

**Rule:** use the station's `notation` for the path, the cache key and the text, and refuse an empty one. Check that each reading belongs to the chosen measure before it counts.

**Why:** `E7190` names three stations. `E7190-southern` is near Eastbourne and `E7190-anglian` is in Lincolnshire, so the bare reference can give one place the rain of another.

**Verify:** `npx vitest run tests/unit/ea-rainfall.test.ts tests/unit/historical-ea-rain.test.ts`.

**Evidence:** 2026-12-26, england-river-record-and-rain.

**Status:** active. Related: [G208], [G393].

---

## G396 — An invisible title is still a string

**Trigger:** choosing between two copies of one feed entry by whether a text is there.

**Rule:** use the test of the renderer (`singleLineText`), not "is a string".

**Why:** a first copy whose title held only invisible characters won over the second copy with the real title. The title is the only name of a warning whose document cannot be read.

**Verify:** `npx vitest run tests/unit/landslide-repeated-number.test.ts`.

**Evidence:** 2026-12-27, small-faults-1229: plan review `codex-R1`.

**Status:** active. Related: [G203].

---

## G397 — A cache write that is left out can let an older negative verdict win

**Trigger:** deciding not to cache a damaged answer, where another entry for the same key can say "nothing here".

**Rule:** drop the older negative entry when the damaged answer arrives, and do not let an overlapping request write one after it (`damagedAlertLists`, `src/services/noaa.ts`).

**Why:** a damaged NWS list is never cached. A cached out-of-bounds refusal for the same point would then answer the next call, although NWS has just sent alerts for it.

**Verify:** `npx vitest run tests/unit/noaa-alerts-damaged-list.test.ts`.

**Evidence:** 2026-12-27, alert-damaged-input: review.

**Status:** active. Related: [G4].

---

## G398 — A count of what a source published comes from the list before the cut

**Trigger:** leaving entries out of a stored answer at read (ended hours, ended periods), where a line of the answer says how much the source publishes.

**Rule:** keep three counts apart. What the source published comes from the list before the cut. What is still ahead comes from the list after it. What is shown comes after the display limit. Name each in its own words.

**Why:** the ended periods of a stored NWS forecast are left out at read. Counted after that cut, a 7-day forecast read as 6 days each evening, and 156 published hours read as "NOAA publishes 154 hours". No row was wrong, only the sentence about the source.

**Verify:** `npx vitest run tests/unit/forecast-noaa-ended-periods.test.ts` (tests 2 and 4).

**Evidence:** 2026-12-27, noaa-forecast-ended-periods: plan triage R1 (days); test drive and diff review `codex-DR-1` (hours), fixed in `1188311e`.

**Status:** active. Related: [G163].

---

## G399 — One answer for many stations can be padded with the times of the late ones

**Trigger:** reading a "current" or "latest" answer that holds many stations and one shared list of times.

**Rule:** find each station's own newest value that is not `null`, by the parsed time of its stamp, and take the time and every other value of that station from the same place in the list (`newestIndex`, `src/utils/geosphereObservations.ts`). Never read the last element for all stations.

**Why:** GeoSphere Austria's list of times holds the newest time of every station, and each value list is `null` except at the station's own time. The last element says nothing about a late station, and a value shown without its own time makes an old reading look new.

**Verify:** `npx vitest run tests/unit/geosphere-observations.test.ts`.

**Evidence:** 2026-12-27, nordic-austria-measured: a recorded national answer held five times, one of them 11 days old.

**Status:** active. Related: [G4], [G197].

---

## G400 — A time zone looked up from coordinates can be the neighbour's near a border

**Trigger:** printing a local time from `guessTimezoneFromCoords` for a place whose country is known.

**Rule:** when the country is confirmed and has one time zone, use that zone (`timezoneOf`, `src/handlers/measuredNearbySection.ts`). Else prefer the zone that the main answer carries over the lookup.

**Why:** the lookup is coarse. It puts the Finnish village of Kilpisjärvi in Norway, so the section's clock was one hour behind the main report above it.

**Verify:** `npx vitest run tests/unit/measured-nearby-section.test.ts -t Kilpisjärvi`.

**Evidence:** 2026-12-27, nordic-austria-measured: live look, 05:30 GMT+1 in the section under 06:30 GMT+2 in the main report.

**Status:** active.

---

## G401 — Two sections that share one lookup warn twice about one failure

**Trigger:** adding a section that asks for the same lookup as another section of the same answer (a county, a country, a station list), each with its own failure line in the log.

**Rule:**
1. Choose one section to own the warning, and write the choice in the header of the other. Do not rely on `wasLogged` alone: a service marks only the failures that it logged itself.
2. When the lookup itself writes the line, as `resolveCountryCode` does, share one lazy promise of it for each answer (`CountryLookup`). A shared request under it is not enough: every caller still gets a line of its own, and a caller that comes after a failure sends the request again.

**Why:** `getCountyFips` (`src/services/usdm.ts`) marks a failed request, but it parses the answer outside that catch. An answer that cannot be read therefore reaches both drought lines as an unmarked error, and each would write its own warning.

**Verify:** `npx vitest run tests/unit/current-conditions-drought-outlook.test.ts -t "cannot be read"`.

**Evidence:** 2026-12-27, drought-outlook: plan triage R4, confirmed by a red test. `src/handlers/droughtOutlookLine.ts` writes nothing about a failed county. 2026-12-28, river-gauges-czechia: plan review R2, before any code; the German and the Czech river section share one lookup (`tests/unit/river-czech-section.test.ts`, "one lookup for both sections").

**Also:** a new request box can make two sections that did not meet before look up the same point. Check `wis2Route` when you
add a box to `measuredProvidersAt`.

**Status:** active.

---

## G402 — A map service's legend and flags can miss a class that is in its data

**Trigger:** turning a class of an ArcGIS layer into text, from its legend or from its flag fields.

**Rule:** read the class word itself, against a closed list, by own key. An unknown word makes the answer unusable. Never derive the class from flags, and never treat "all flags 0" as the empty class.

**Why:** NOAA's drought outlook layers (`cpc_drought_outlk`) have a class `Worsens` that is missing from the service's own legend. Its four `fid_*` flags are all 0, the same as for `No_Drought`. Code that reads the flags prints "No drought" where NOAA expects the drought to get worse.

**Verify:** `npx vitest run tests/unit/cpc-drought-outlook.test.ts`.

**Evidence:** 2026-12-27, drought-outlook: point answers for Kailua-Kona and the national maps, compared with NOAA's published map images.

**Status:** active. Related: [G4], [G117].

---

## G403 — Parts of a call that start together lose the second chance that a later start gave

**Trigger:** making steps of one tool call run at the same time that ran one after another.

**Rule:** replay short outages, not only sources that never answer: one source, two at once, everything at once, and a source that fails twice. Compare what each answer lacks with the old order. Ask again for what failed, at the time the old order would have asked, and only when enough of the call's budget is left. Do not add the times of steps that shared one wait. A second try above a cache must first make sure that the cache did not keep the partial answer.

**Why:** in a row, the alerts were asked seconds after the start, when a short outage was already over. Started at once they met it. The first version passed 591 replays of a single outage and then lost 174 of 394 lists when two sources failed together. When two answers are incomplete in different parts, compare the warnings they show; the number of missing parts says nothing.

**Verify:** `npx vitest run tests/unit/weather-summary-concurrency.test.ts tests/unit/alerts-unread-parts.test.ts`.

**Evidence:** 2026-12-27, summary-speed (v1.126.0): three independent test drives and three reviews. Rare losses remain when a source fails more than once in one call; the answer says so.

**Status:** active. Related: [G202], [G216], [G239]. Not lintable.

---

## G404 — A short forecast with a fresh issue time can still start at the wrong time, and a missing rate is not zero

**Trigger:** reading a nowcast or another series of a few hours, and printing "none expected" from it.

**Rule:** read the coverage field first: where no radar reaches, MET Norway's nowcast answers HTTP 200 with one step and no rate. Say "dry" only when every step has a rate and every rate is 0. Test the time of the first step against the clock, not only the issue time: a series that starts more than one step beyond the allowed lead is a failure. The product only moves existing rain forward, so the text must say that rain which forms later is not in it.

**Why:** a series shifted by one day under a fresh `updated_at` printed "No rain or snow is expected", and the weather model was not asked. Another model had rain at Esbjerg and Aalborg at the moment when the radar answered `no coverage` there.

**Verify:** `npx vitest run tests/unit/forecast-nordic-nowcast.test.ts`.

**Evidence:** 2026-12-27, nordic-rain-nowcast (v1.128.0): eight live points, and diff review `codex-B1`. The shifted series was made by the reviewer, not seen live.

**Status:** active. Related: [G169], [G4]. Not lintable.

---

## G405 — A range written "from low to high" reads as a rise, and rounding can make its two ends equal

**Trigger:** printing the lowest and highest value of a period beside the newest one.

**Rule:** write "between X and Y", never "from X to Y". Decide whether the line is shown from the printed numbers, in one unit only, and leave it out when the two are equal as numbers (`1.00` and `1.0`). A value above 0 that prints as `0.00` needs words ("less than 0.01"), because zero reads as dry.

**Why:** Torsebro Övre fell from 17.3 to 0.003 m³/s within one hour, and "from less than 0.01 m³/s to 17.3 m³/s" said the opposite.

**Verify:** `npx vitest run tests/unit/smhi-flow.test.ts`.

**Evidence:** 2026-12-27, river-gauges-sweden (v1.129.0), live file of 17:45Z and diff review `codex-m1`.

**Status:** active. Related: [G158]: a service with one national cache key keeps its answer for a new town, so a test must stub the method, not only change the place. Not lintable.

---

## G406 — A new way to choose between two safety answers can lose a warning that the old way kept by luck

**Trigger:** changing the rule that picks one of several answers of an alerts source, or adding a source whose failure starts another try.

**Rule:** run the released rule beside the new one through all tries. Show another answer only when it has every warning of the old choice that has not certainly ended, with the same printed words. A new source has no say in the old choice: its own success or failure must not count there. Group the note of an answer by the feed that was read, not by the language that a document states. A step after the released choice that asks for all of its warnings is safe only if the note holds what each renderer prints (after its cross-source filter, in the form of that answer, with the title of an unread message and the certain end), and if it looks at every try after the one it would show. The gain needs its own tests: for the point, not ended, not cancelled in a list that was only partly read, and no level from before midnight.

**Why:** three designs in a row passed their own tests and still lost a live warning: one for a warning whose document named another language, one at a third try, and one only after two finished branches were joined. In the last case a failed avalanche bulletin started a second try, the level counted as a gain, and the answer without the weather warning won. A first version of Norway's cure had no tests for the gain: it brought cancelled warnings back and gave up a level 5 for a warning far away.

**Verify:** `npx vitest run tests/unit/alerts-unread-parts.test.ts tests/unit/weather-summary-concurrency.test.ts`. For a new rule also compare random answers, made to collide, with the released code. Include a warning on a middle try only, two real answers with and without MeteoAlarm's list, and three tries with an old level, no level and a new level.

**Evidence:** 2026-12-27, summary-leftovers and avalanche-switzerland (v1.130.0). 0 live warnings lost in 255,689 random choices; the joined code before the cure lost some in 2,338 of 64,218. Norway's NVE section was cured by a step after the released choice (summary-norway-warnings, 0 new losses in 1,200,000 random calls).

**Status:** active. Related: [G239], [G279], [G403]. Not lintable.

---

## G407 — SLF's bulletin: no level is a missing field, and a day can have two levels in any order

**Trigger:** reading SLF's avalanche bulletin (`slfBulletin.ts`) or another CAAML list.

**Rule:** use version 5 of the interface: it lists a region without a level, with no level field at all, and version 4 leaves the region out. Count an entry as "no level" only when nothing of a bulletin is in it; otherwise it is unreadable. Show the higher of two levels first. Match all outlines before an answer: a neighbour whose outline is broken can be the one with the level. SLF asks for little load, so a list that is not whole is held for some minutes too.

**Why:** an entry that had lost its level but kept its problems read as "no level" and left the ✅ standing.

**Verify:** `npx vitest run tests/unit/slf-bulletin.test.ts tests/unit/slf-service.test.ts`.

**Evidence:** 2026-12-27, avalanche-switzerland (v1.130.0): recorded files of April, August and December, and diff review `codex-B1` to `codex-B4`.

**Status:** active. Related: [G8], [G169]. Not lintable.

---

## G408 — A measured 0 or a height of 0 can mean "not known", and a test on a dated file expires

**Trigger:** reading station values of SMHI, MeteoSwiss or DWD, or adding another national station source.

**Rule:**
1. SMHI writes height 0 for a station whose height it does not know. Treat it as none, never as sea level.
2. DWD's rain row has an indicator beside the amount. With indicator 1 and an amount that prints as 0, the station did detect precipitation: say it.
3. DWD's quantities are in separate files. Join them by time stamp, and drop the quantity whose file is behind.
4. An end date in a cached station list is tested when the list arrives. Give each test that parses a dated fixture its own clock, fake or passed in.
5. A section that waits for the main answer must end when the main request fails.

**Why:** the driver found "0.0 mm" at a station that had just counted 8 minutes of precipitation. A test with a recorded DWD list and the real clock was green on the day it was written and would have turned `npm test` red two days later.

**Verify:** run the changed test files with the clock moved ahead: a `--require` file that replaces `Date` with one that adds some days, in `NODE_OPTIONS`. Prove the method first on a test that must fail. Tests that start a child without `NODE_OPTIONS` fail for another reason.

**Evidence:** 2026-12-27, measured-stations-se-ch-de (v1.131.0): diff review `codex-M1`, test drive F1 (25 of 534 recorded zero rows). The whole suite of v1.129.0 at +5 and +370 days: no expired test.

**Status:** active. Related: [G67], [G293]. Not lintable.

## G409 — An NWS report with no decoded values: when its raw text may be read, and what the copy must keep

**Trigger:** taking a value from `rawMessage`, from another copy of a report, or changing what ends the station walk in `get_current_conditions`.

**Rule:**
1. A core value that is `null` beside other values is probably one that NWS withheld (its flag is `Z`, not `X` or `Q`). Never fill it from `rawMessage`. Only a wholly empty report may be read from its text. Two exceptions. A gust that is `null` with the flag `Z` beside a decoded wind may be read from the text (`gustFromRawReport`), when the text states the same wind. NWS loses gusts by time, not by value: in many ten-minute slots nearly all are kept or nearly all are lost, and lost ones agree with their neighbours as well as kept ones. Never fill a wind that is missing itself. And cloud layers that NWS sent as an empty list (`cloudsFromRawReport`): they are lost by time too, and in 11,641 reports with both, no accepted text differed. Use them at the cloud line only and never write them into `props`, or the heat line would say "overcast". A list that `readableObservation` emptied is not one that NWS sent empty. NWS decodes `FEW000` (rain or fog on the ground) as `CLR`, so a height of 000 is refused.
2. A decoded reading of a neighbour within 25 km goes before the raw text. A station with no readings can already give the caller a heat warning, from that neighbour.
3. `observations/latest` and the observation list can hold different fields for one report of one station. Keep the body that is shown today, and compare station and time first.
4. On a copied observation whose temperature, humidity or wind you replace, drop `windChill` and `heatIndex`.
5. Look for another report header in the text after `RMK` before you ignore the rest.

**Why:** raw text first lost a heat line at Wheeler AFB in 25 of 480 moments. A leftover 0 °C wind chill hid the frostbite line at −25 °C, and a leftover −45 °C put one beside a heat line. At Kahului the list entry had no words and no clouds, and `latest` had both.

**Verify:** replay the whole ordered station list on both builds, not one station. Serve two different bodies for `latest` and the list: a stub with one body for both hides the loss. Test joined copies with the optional `T` group in none, one and both. When a second rule refuses the same body, dropping the first one stays green: use a wind of 33.48 in m/s for the unit, and wind 0 with `36000G15KT` for a speed of 0.

**Evidence:** 2026-12-27, us-empty-report-raw-text: plan review `codex-R1` (2026-12-22 21:15Z), diff review `codex-B1` and `codex-B2`, test drive F1 (PHOG, 2026-12-28 00:54Z); 2026-12-29, us-gust-from-raw-text: 2,801 of 6,102 gusts lost, replayed on 66,552 reports; us-clouds-from-raw-text: 13,795 empty lists filled, the same reports.

**Status:** active. Related: [G84], [G355]. Not lintable.

---

## G410 — A national station file can be half-written and still well-formed, and its fields can look like others

**Trigger:** adding a national weather or river station source, or reading ARSO, CHMI or LVĢMC.

**Rule:**
1. A file that the publisher rewrites in place can be served as a part (ARSO: 25, 26, 27, 83 and 88 of 102 stations, for about 3.5 of 10 minutes). Refuse a small part and hold a large one for minutes only. One minimum count is not enough. For ARSO's current readings the committed list `src/data/arsoStations.ts` fills the gap: make it again (`npm run generate:arso-stations`) when stations change.
2. One file can mix stations with 10- and 30-minute intervals. Read the interval before you name a period.
3. A daily file can be missing for the first hour of the UTC day (CHMI, until about 01:02Z).
4. `LATITUDE` in a station list can be degrees, minutes and seconds as one number (LVĢMC). Use `GEOGR2` and `GEOGR1`.
5. An id can already hold the separator that a file name seems to add. Build the path from one recorded pair of id and URL.
6. A parser that tests the listed place of its caller makes that place part of the cache key. Else a shared or cached read skips the test of the second caller.
7. A report whose text has minute precision is compared by the minute. Else a copy with other seconds supports itself.

**Why:** the plan refused a list under 80 stations, and the first live look met one with 83 that lacked Koper and would have been kept for 12 hours. The diff review showed 3.8 °C at a place 33 km away from a cached file.

**Verify:** fetch such a list every minute for a quarter of an hour before you choose its limits. Test the second caller at the same time as the first and after it. A recorded station inside the radius can still be outside the reader's shortlist (G247): check that the section is there.

**Evidence:** 2026-12-27, measured-stations-more: `77c6f1aa`, diff review `codex-B1` and `codex-B2`, test drive (lists of 03:45Z and 03:55Z).

**Status:** active. Related: [G247], [G408]. Not lintable.

---

## G411 — In a CAAML file a region without a level is only absent, and a filter by prefix hides a damaged number

**Trigger:** reading an avalanche bulletin of Austria, South Tyrol or Trentino, or another CAAML file that lists only regions with a level.

**Rule:**
1. Say "no level" only of a file that was read whole and names no region that the committed outlines lack. Run `npm run generate:avalanche-regions` each November.
2. Test the form of a region number and the known services first. A filter by prefix takes a damaged number for a foreign one.
3. A cut list casts doubt on a region that was found too, not only on one that is absent: a higher level can be in the lost part.
4. The first level of a region is often not the highest. Sort them.
5. `static.avalanche.report` answers 301 to `avalanche.report`, and no client here follows a redirect.
6. **One region can stand in two bulletins of one file with different levels** (7 of 12 regions of Lombardy on 2026-12-28). Take the more cautious one, whatever the order, and name the other. So a lost region number in another bulletin can hide a higher level of a region that was found.
7. **An AINEVA file is valid from midnight to midnight, Italian time.** From about 17:00 `latest` is only tomorrow's. Today's is at `/albina_files/<date>/<date>_<id>_en_CAAMLv6.json`.
8. **Choose the highest level for each period apart.** Two regions of one place that are equal today can differ tomorrow, and a level for tomorrow never pushes out a level in force. On an edge a level in force goes first. A higher one that is over (48 h at most) or has not begun is named beside it, in the line at the top too, and counts in `levelIds`. With none in force the higher one goes first, marked. SLF's `bulletinAt` (`slfBulletin.ts`) still takes the highest level without the clock: leave it until a file with two validities for one region is seen.
9. The `name` of a region in AINEVA's files is an old one (Piedmont: `CN-01`, `CN-05`). Use the number, and print the outline's name. For Marche nothing proves that the numbers fit, so it is left out.

**Why:** the diff review cut recorded files, and a region whose higher level was lost kept the lower one with no line about it.

**Verify:** `npx vitest run` on the avalanche test files of the branch. Cut and damage recorded files at every place, and compare each level and each ✅ with those of the whole file.

**Evidence:** 2026-12-28, avalanche-austria: diff review, and test drive (88,000 damaged files, no fault after the fixes).

**Status:** active. Related: [G407], [G169]. Not lintable.

---

## G412 — Two outlines can meet at an outer corner, so a margin around both reaches a place outside both

**Trigger:** finding the warning region of a point with a margin for coarse outlines, or joining the outlines of two publishers.

**Rule:**
1. A margin around each outline gives a point outside both a level where they meet at an outer corner (46.5088, 11.8320 and 46.85373, 10.46608). Decide which outline must hold the point before the margin counts.
2. The country of the point decides first. Then the outlines that hold the point count, and only when none does, all regions of that country within 0.5 km. In Italy a line says that the point is just outside. (Until v1.136.2 the margin counted in Italy only when an Austrian outline held the point.)
3. On an edge look at every region in reach. Of two with the same highest level show the one that covers more metres and name the other.

**Why:** a place in Belluno and one in Switzerland would have got a level from a service that does not cover them.

**Verify:** test points on each state edge and in the 0.5 km gap, with equal, higher and lower levels and with one side unread or over.

**Evidence:** 2026-12-28, avalanche-austria: test drive (12,630 places with two or more regions).

**Status:** active. Related: [G407], [G53]. Not lintable.

---

## G413 — A file of measured values can hold a forecast beside them, and a publisher can call a flood normal

**Trigger:** reading CHMI's river files, or another hydrological file with several series.

**Rule:**
1. Pick a series by its exact name. `H_F` and `Q_F` in CHMI's file are forecasts, so "the newest row" without the name is a value from the future. Never fall back to them when `H` or `Q` is missing.
2. Do not work out a flood degree from the thresholds, and do not print the publisher's state unless the data give it. At Římov the discharge went from 0.23 m³/s (file, 01:10Z) to 298 m³/s (the publisher's page, 01:20Z), three times the limit of the highest degree, and the page called the station normal.
3. In a range over the last hour test the age of every value at the clock of the answer, not only that of the newest one.

**Why:** 158 of CHMI's stations are marked for a forecast, up to two days ahead. A degree of our own would have been the highest one at Římov, against the publisher. The diff review found expired values in the range of the hour, and it showed by a mutation that no test would have seen a fallback to the forecast.

**Verify:** remove `H` and `Q` from a recorded file that keeps its forecasts: no read of a forecast, no section. Read one held file again at 6 h and one millisecond later (`npx vitest run tests/unit/chmi-rivers.test.ts`).

**Evidence:** 2026-12-28, river-gauges-czechia: design D4, D5 and D7, diff review B1 and M3.

**Status:** active. Related: [G180], [G410]. Not lintable.

## G414 — A section that stops early must ask "is there anything to show?", and its reserve is lost time

**Trigger:** a section of an answer that waits for several requests, stops before all of them have come, and shows the ones in hand.

**Rule:**
1. Before the last wait is left out, test that something in hand can be shown, not that something has come. An answer that is too old counts as nothing.
2. Keep the time between the end of the requests and the end of the section as short as the work needs. A good answer that comes in that time is lost.

**Why:** Czech river files that had come but were too old stopped the last wait, and the whole section was lost (plan review `codex-R2`). A reserve of 250 ms then lost a file that `main` showed (diff review `codex-B1`); 50 ms is enough for a choice in memory.

**Verify:** in `czechGaugeSection.ts` test `files.size === 0` in place of `hasChmiReading`, or set `CHMI_RIVER_FILES_RESERVE_MS` to 250: rows of `npx vitest run tests/unit/river-czech-section.test.ts` go red.

**Evidence:** 2026-12-28, small-gaps-1228.

**Status:** active. Related: [G200], [G202]. Not lintable.

## G415 — A 0 ms timer set inside a Vitest fake tick fires one millisecond later

**Trigger:** a second wait that starts when a first one has used up the same end time, tested with fake timers.

**Rule:** do not start a wait with no time left. Test the time that is left first.

**Why:** the section ended at 5,751 ms in the test and not at 5,750 ms, so a literal from the design stayed red.

**Verify:** in `czechGaugeSection.ts` replace `if (!cut || leftMs() > 0) await` by `await`: "the list after 4,000 ms" goes red.

**Evidence:** 2026-12-28, small-gaps-1228, plan review `codex-R4`.

**Status:** active. Not lintable.

## G416 — What is added to an alerts answer can change the schedule of the tries, or push a printed warning into a count

**Trigger:** adding warnings to an answer of `get_alerts`, or to its private note (`unreadParts.ts`), when `get_weather_summary` chooses between several tries.

**Rule:**
1. The choice that sets the times of the tries must not see the addition. Give the added part an explicit, empty `asStated`.
2. Compare what the answers print at the requested detail, not what their data hold. Keep apart a warning with a block of its own, a translation of which only the headline or text stands under another one, and a warning that is only counted.
3. Test with the summary's real schedule under a tool budget. A driver that asks again by `lacksSomething` alone cannot see a wrong schedule.
4. A completed answer belongs in a step after the choice between the tries, never in the choice. Ask for a gain at the place and for every live warning that the chosen answer prints, and let every display limit grow with what is added, or the added warning pushes out one that is printed today. Where one warning can have any number of entries, as areas have, no sum of limits is enough: print them all.
5. Hold the areas of a printed entry apart from its text in the note. In one string, an entry that gains an area reads as another warning, and the better answer is refused.
6. A comparison of two answers checks every form in which a warning is printed (block, line, name) at every detail level. One that compares only counts at `summary` cannot see a line that became a count.
7. Evidence that a warning ended (a `Cancel`, an `Update`) counts for the whole call, also when it was read in a list that was then refused. Filter and render again at the choice, by the clock of the choice, and also in the branch that returns early. A looser comparison for the new answer must not reach the existing choice: run the branch with the feature off and compare bytes. A display limit grows only for the block that was added to.

**Why:** with the earlier warnings in `asStated` a third try started and a live warning was lost (plan review `codex-R1`). Later an answer that held every warning won, but ten older ones filled the display limit, so a live one stood only in "…and 1 more" (test drive, diff review `codex-B1`), and in the Turks and Caicos Islands a full entry shrank to a line under another warning (`codex-B2`). The next item lost Mexico's undrawn warnings the same way at `summary`, and its own check compared counts there, so only an independent driver saw it.

**Verify:** make `printsAllOf` return true, or leave `asStated` out of the earlier part: rows of `npx vitest run tests/unit/weather-summary-language-feeds.test.ts` go red.

**Evidence:** 2026-12-28, summary-language-feeds; 2026-12-29, summary-document-failure. 2026-12-29: a retry can answer 200 with one damaged rating. The source then lacks nothing to ask for (`missing` 0) but is not `whole`, or a level that the first try had reads as over (`regionalAvalanchePart`). Test a failed request and a damaged body.

**Status:** active. Related: [G279], [G403], [G406]. Not lintable.

---

## G417 — A data hub can hide the instrument behind a parameter name, and an empty window can be a 404

**Trigger:** reading EUMETNET MeteoGate, or adding a source that joins the stations of many owners, or a WFS table of observations.

**Rule:**
1. Read the title of the series, not only the parameter name. KNMI's temperature 10 cm above the grass is served as `air_temperature:2.0:point:PT0S`; the one at 1.5 m is `PT1M`. In Norway `PT0S` is the right one.
2. A hub that states no averaging period for wind gives no wind line. Do not take the period of the national service.
3. `-32766` is a fill value in the hub. A range test drops it; a null test does not.
4. The hub answers a window with nothing in it with status 404 and `Requested data not found.` That is a failure in the log, not a lost station. The next station is tried.
5. A batch answer has no ids (Open-Meteo elevation). Sort the request, use that one order for the key, the request and the parser, and hold each height with its station number. A key in one order and an answer in another gives a station the height of its neighbour.
6. A WFS table with millions of rows (RMI) needs a time filter in every request. Make the start time a required argument of the only function that builds the query. Without it an answer took 19 seconds.
7. Prove an amount's period with wet hours before you name it: six 10-minute amounts that end at the hour against the hourly amount.
8. Before the cache write refuse a list with a next page or counts that contradict what came: a first page can pass the minimum count and still lack the only station near the user. Count a value as readable only when it is a finite number or an explicit null.

**Why:** the grass temperature is about 1 °C low on a clear night and looks like any other value. In the rain check 33 of 38 wet hours agreed, and only 6 of 33 when shifted by ten minutes.

**Verify:** compare one airport with its METAR (Schiphol 8.2 °C against 08, Eindhoven 6.5 °C against 06, 2026-12-28 20:00Z).

**Evidence:** 2026-12-28, measured-stations-1228 (diff review `codex-B2`, `codex-B3`): `a39cb3f9`, `3dc29da0`, `8c30c809`.

**Status:** active. Related: [G4], [G197], [G208], [G410]. Not lintable.

---

## G418 — A daily value belongs to the hours of its station and year, and two files of one publisher can order their columns in another way

**Trigger:** reading daily station values of a new publisher, or joining a "recent" and a "historical" file.

**Rule:**
1. Read the columns by name. DWD's `recent` and `historical` daily files have them in another order: by place, a form code becomes rain.
2. Read the hours of a day from the file's own table. Berlin-Tempelhof changed them on 1 April 2001, Berlin-Zehlendorf never did before it closed in 2006. The date of a change comes from that table too: with the first day after it missing, the days with values would move it.
3. Take no joined series. GeoSphere's `COMBINED` entries give today's place for all their years. Use `INDIVIDUAL` ones only.
4. The last day in DWD's station list is the day of the list for an open station, not its last value.
5. Zero has more than one form. GeoSphere sends -1 for no precipitation and 0 for less than 0.1 mm; DWD sends 0.0 with a form code for a trace.

**Why:** each of these gives a number that looks right and is not.

**Verify:** `npx vitest run tests/unit/dwd-daily*.test.ts tests/unit/geosphere-daily*.test.ts`. Compare one week by hand with the raw files.

**Evidence:** 2026-12-28, station-history-de-at: design samples and build. 2026-12-29, FMI daily: `-1` is none and `0` a trace, but at stations that measure only rain `-1` also stands on wet days. One `fmisid` that FMI does not know gives HTTP 400 for the whole request, and old national days hold many such numbers. Seconds before 1970 are negative. axios writes a repeated query name as `name[]`.

**Status:** active. Related: [G280], [G408]. Not lintable.

## G419 — A national gauge feed can hold a wrong station zero or two units, and nothing in the data marks it

**Trigger:** reading levels or discharges of a new river service.

**Rule:**
1. Compare several levels with the publisher's own page before showing any. Two of eight FOEN levels differed (station 2635 by 4.81 m, Bern by 0.07 m).
2. Test the unit on each row. FOEN's `data_live` gives l/s at small streams and m³/s elsewhere, and names no unit. Read `data_10min_mean`.
3. A complete CKAN page can still have a `next` link. Compare the exact `total` with the number of rows.
4. FOEN allows one download of the same data in 10 minutes, across lanes and live runs too.
5. Missing rows say nothing about the instruments. "This station has no discharge" needs evidence of its own (here: a lake by its published name), else a doubtful level comes back when the discharge feed stops.
6. Resolve two different values of one time before any use of the series, also at older times: a later good reading moves the contradiction out of the check of the newest row, and it becomes the maximum of the hour. The Czech, Swedish and Swiss river sections and the US water level follow this: no range, or no reading.

**Why:** 752 l/s at a village brook reads as more than the Rhine at Basel.

**Verify:** `npx vitest run tests/unit/foen-rivers*.test.ts tests/unit/lvgmc-rivers*.test.ts`.

**Evidence:** 2026-12-28, river-gauges-next: design samples, live look, and codex-B1 and B2 of the diff review.

**Status:** active. Related: [G410], [G417]. Not lintable.

---

---

## G420 — A daily station table can hold today's unfinished day, a false zero, or a stamp that names the wrong day

**Trigger:** reading a daily station file or table of another service for `get_historical_weather`.

**Rule:**
1. Drop today's unfinished day at receipt, before the cache write, or it is served as a whole day tomorrow.
2. A validated 0 can come from a blocked gauge. Compare a long run of exact zeros with the other stations (RMI: 7 days or more, while 9 stations had rain on 5 of them).
3. The clock time in a daily stamp does not say which day it belongs to. Prove it against 10-minute values.
4. Do not guess a row limit from one file: Klementinum has 91,700 rows, from 1775.
5. Two formats of one publisher can differ in the end comma and in the seconds of a stamp.
6. "Two days late" is not "the last two days are missing". Read the file's `Last-Modified` before you write it in a text.

**Why:** Buzenol (Belgium) had validated zeros for weeks with rain all around. CHMI's file of the month, written on 29 December at 00:34Z, ended on 27 December; the design had said that the last two days are always missing.

**Verify:** `npx vitest run tests/unit/rmi-daily.test.ts tests/unit/chmi-daily.test.ts`.

**Evidence:** 2026-12-29, station-history-next.

**Status:** active. Related: [G418]. Not lintable.

## G421 — An end at midnight can mean the end of that day, and the periods of one bulletin can have a gap

**Trigger:** reading a warning list whose ends are bare dates or times with no offset, or that has one row for each period.

**Rule:**
1. Compare the ends of recorded lists with their own texts before the clock may hide a warning. Read a `00:00:00` as the end of the day it names when the texts say so.
2. Between two periods of one bulletin the warning is neither over nor in force: print the next start. Judge each period by its own end: a broken end on a later period must not reopen one that has passed.
3. A row that cannot be read can be the last period of any bulletin. Then no end is certain.
4. "Terminated" somewhere in a text is no end: it can hold for one area, or for later. Accept an end by closed lists, never by a pattern with exceptions: each list of excluded words missed the next one ("Without", "Save", "Remains And").

**Why:** in 7 of 30 bulletins of MET Malaysia the published end, read as written, came before the end in the text, and would have hidden a sea warning in force. A bulletin of 14 December had no period between 18:00 and midnight.

**Verify:** `npx vitest run tests/unit/malaysia-warnings.test.ts`.

**Evidence:** 2026-12-29, warnings-malaysia.

**Status:** active. Related: [G162], [G420]. Not lintable.

## G422 — A limit on decimal numbers is decided by rounding error at its edge

**Found:** 2026-12-29, small-faults-1230c. **Trigger:** comparing a difference or a product of decimal values with a limit (`Math.abs(a - b) <= 200`, `gust > wind * 1.2`).

300.6 − 100.6 is 200.00000000000003, so a station at exactly the limit was dropped. 14.4 is above 12 × 1.2, but 12 is not above 10 × 1.2, so the wind speed alone decided
whether a tie was printed.

**Rule:** give the edge a margin far above the rounding error and far below the step of the published values, in one shared function: `isWithinElevationLimit`
(`src/utils/elevationLimit.ts`) `fitsMainTemperature` (the 25 °C limit) and `isSignificantGust` (`src/utils/gustRule.ts`, every gust line). Decide the tie so that nothing shown today disappears, and prove it with every pair of the
published steps.

**Status:** active. Related: [G345]. Not lintable.

## G423 — A server that sends the wrong intermediate certificate works in a browser and fails in Node

**Found:** 2026-12-29, pagasa-certificate. **Trigger:** `UNABLE_TO_VERIFY_LEAF_SIGNATURE` from one host, often just after it renewed its certificate.

**Rule:** compare the issuer of certificate 0 with the subject of certificate 1 (`openssl s_client -showcerts`). If they differ, add the public intermediate for that exact host in
`src/utils/missingIntermediate.ts`, from the "CA Issuers" address in the leaf, checked against a root in Node's list. Never turn the check off, and never use `ca`: it replaces the
whole default list, the user's `NODE_EXTRA_CA_CERTS` included. Never set `allowPartialTrustChain`: the intermediate would then count as a root.

**Why:** Node does not fetch a missing intermediate. OpenSSL looks in its store before it looks at what the server sent, so an expired copy there breaks a repaired server
(`CERT_HAS_EXPIRED`, measured). An agent's pool key does not name `secureContext`, so a host with its own context needs its own agent.

**When a feed comes back, look at what it carries.** All 94 documents of the repaired feed were flood advisories, so its old "no active warnings nationwide" with a ✅ said more than the list can.

**Verify:** `npx vitest run tests/integration/missing-intermediate.test.ts`.

**Status:** active. Related: [G114], [G276]. Not lintable.

## G424 — What a summary adds from an earlier read must be judged by what is printed, in an order that no index decides

**Found:** 2026-12-29, summary-kept-parts (four reviews and an independent driver). **Trigger:** adding kept documents to an answer, or a line that compares it with another read of the same call.

**Rule, kept documents:**
1. Judge each one alone against the chosen answer, never in index order.
2. Compare what is printed, area names included, not only what is lost: room that a kept warning makes, in the list of warnings or in a list of area names, can bring an ended warning into print.
3. Add no more than the display limit grows by. Break ties by the whole text, the instruction and the areas included: two documents can share identifier, time, headline and description.
4. One that is over takes no place, and one that a read ended goes last.
5. Do not write whole outlines as JSON to compare warnings.

**A comparison test must keep the released feature on.** A shallow copy of a result lost its `WeakMap` entry, so the test compared with a version without the older feature and passed with the new one removed.

**Parked: a line that names a higher avalanche level of a later try** (branch `feat/later-avalanche-level`). Each of four reviews found a new false line. The readers keep one publication time for a region, but a file can have
two bulletins for it; a region number can be missing, or be an object; "not read" and "nothing published" differ; a level can end during the last wait. Build that list of bulletins in the readers before another attempt.

**Verify:** `npx vitest run tests/unit/weather-summary-some-kept.test.ts tests/unit/unread-parts-outlines.test.ts`.

**Status:** active. Related: [G239], [G385], [G416]. Not lintable.

---

## G425 — A shuffle by a random comparator gives another order on another version of Node

**Trigger:** a test with made-up random cases, or any `sort(() => random() - 0.5)`.

**Rule:** draw one random number for each element and sort by it. How often and in what order a sort calls its comparator is the engine's choice, so a seeded generator does not help. Run a new randomised test on every Node version of the CI matrix before the push: the local gate runs one version only.

**Why:** the release commit of v1.143.4 was green on Node 22 and 24 and red on Node 26. The server was right; the test looked for warnings at places that the shuffle had moved.

**Evidence:** 2026-12-29, `tests/unit/weather-summary-some-kept.test.ts`, CI run 52625844938, fixed in `d7c4b617`.

**Status:** active. Not lintable.

## G426 — A higher byte limit alone reads a large area drawing only in part

**Trigger:** raising a size limit for a file of area outlines, or adding a feed whose warnings cover a whole state.

**Rule:** measure the points per ring and the repeated rings too, not only the bytes. SACHET's files for large states are 2 to 6 MB, write every ring twice, and have rings of more than 10,000 points, which the usual limit cuts. `parseLargeOutline` (`src/utils/capParse.ts`) reads them with limits of their own. Such a drawing may put a warning over a point and never leave one out. A warning matched by one brings its own place in the display limit, or it pushes a more severe one out of the list. Do not read such a file while a listed document is missing: the summary needs that time for its second try.

**Why:** a drawing read in part looks whole to the next reader. Used to leave a warning out, it would take a real warning from the answer.

**Evidence:** 2026-12-30, 3 of 15 Indian warnings; the largest file 5.83 MB with 291,422 points, 145,711 without the copies.

**Status:** active. Related: [G8], [G378]. Not lintable.
## G427 — A folder listing and the file that it names can describe different moments

**Trigger:** a publisher moves a file between folders, and a listing decides which address is asked.

**Rule:** the listing is a hint. While the file can move, ask the other folder once when the first one has no file, inside the limit on files. Test with a listing that is older than the move, and with one that could not be read.

**Why:** a listing is kept for 10 minutes. A move after it sends the only request to the old address, and a section that was there is gone.

**Evidence:** 2026-12-30, small-faults-1231 (diff review B3), CHMI's month files on 4 January (`otherChmiMonthFolder`, `src/utils/chmiDaily.ts`).

**Status:** active. Not lintable.

## G428 — A complete series of daily values can be estimates that nobody marked

**Trigger:** a new source of daily station values, or a series with no gap at all.

**Rule:** compare the daily values with the station's own hourly measurements before they are called measured. A complete series proves nothing. Compare the stated hours of a day too: sum the hours both ways and see which one fits. DMI's `climateData` fills gaps and corrects values with no mark, so `confirmedDmiDays` (`src/utils/dmiDaily.ts`) shows only a day that the hours (`metObs`) confirm.

**Why:** station 06052 had 365 daily highs in 2025 and no hourly measurement. In the Faroe Islands DMI states 06 to 06 UTC, but the amounts are the sums of 00 to 24 UTC, on 285 of 285 days.

**Evidence:** 2026-12-30, station-history-dk-si. Also seen there: DMI refuses `sortorder=observed,ASC` with 400.

**Status:** active. Not lintable.

## G429 — An archive that answers for fewer stations than asked, and in another form for one day

**Trigger:** a request with several stations or for a single day to ARSO's archive, or to any interface with no documentation.

**Rule:** count what comes back against what was asked for. ARSO's archive answers for the first two station numbers and leaves out the rest without a word, and a question for one day has another form with no date in it. Ask for two at most, and from the day before the range.

**Evidence:** 2026-12-30, station-history-dk-si (`src/utils/arsoDaily.ts`, `tests/fixtures/arso-daily/one-day-form.xml`).

**Status:** active. Not lintable.

## G430 — A time that cannot exist still says that the feed is in doubt

**Trigger:** leaving out entries with an unreadable time before the code decides whether all entries are of one forecast cycle.

**Rule:** keep the doubt apart from the usable times. An impossible time takes no part in the arithmetic, and its presence makes the answer incomplete, so that the next snapshot is tested too.

**Why:** with the bad entry simply gone, a mixed pull looked like one confirmed cycle, and a valid turbulence area in the next snapshot was no longer shown.

**Evidence:** 2026-12-30, small-faults-1231 (diff review B2), `evaluateGAirmets` rule 7 (`src/utils/aviationHazards.ts`).

**Status:** active. Related: [G4]. Not lintable.

## G431 — To put a warning of an earlier read back into an answer is a claim that it is in force

**Trigger:** using what an earlier try of one call read, because a later try failed.

**Rule:** do not merge it into the later answer. Leave that answer as it is, and say apart from it that another read listed the warning, and that it may be over. Leave a warning out only when its own certain end time is over or the shown answer has it. Do not look for proof that it was cancelled: name it. Take the place of the block from the renderer, never from a search in the text.

**Why:** a merge needs proof of the list, the sender, the copy, the clock, each cancellation and the display limit. A first version had eight faults in review: it could show a cancelled warning as active, or push a live one out. The block that names it needs none of that proof. A search for certain cancellations inside the block had a fault in each of three more reviews, so it was removed.

**Verify:** `tests/unit/weather-summary-other-reads.test.ts` (the inputs B1 to B8 of that review).

**Evidence:** 2026-12-30, summary-short-lists (dropped) and summary-earlier-line.

**Status:** active. Related: [G43], [G195], [G239].
## G434 — Open-Meteo's ocean current is in km/h, not m/s

**Trigger:** printing a quantity whose unit the request does not set.

**Rule:** read the unit in the answer (`current_units`, `hourly_units`). With a missing or unknown unit, print no number.

**Why:** the marine API sends `ocean_current_velocity` in km/h unless `wind_speed_unit` is set. The server printed the number as m/s up to v1.144.0, so every ocean current was 3.6 times too fast. Its text for miles per hour is `mp/h`.

**Verify:** `tests/unit/marine-current-speed.test.ts`, and `current_units` in a live answer. No test with a made-up body can find a wrong unit.

**Evidence:** 2026-12-30, code review of older safety paths. Miami: 5.8 km/h without a unit, 1.60 m/s with `wind_speed_unit=ms`.

**Status:** active. Related: [G4].

## G435 — A UV of 0 at the end of the data is not always sunset

**Trigger:** deciding from hourly UV values whether a day's peak is known.

**Rule:** a last value of 0 ends the day's sun only from noon on. Before noon it is the night before sunrise, and the peak is not known. This holds only in a whole hour list (`isWholeHourlyAxis`): in a damaged one no low peak is known.

**Why:** the last day of the air quality forecast often ends before sunrise. It read `UV 0 (Low)` in recorded answers for six cities.

**Verify:** `tests/unit/air-quality-uv-incomplete-day.test.ts`, `tests/unit/air-quality-missing-rows.test.ts`.

**Evidence:** 2026-12-30, safety-review-2 (N1).
## G432 — A display limit on safety data hides by its sort key

**Trigger:** showing the first N of a list of warnings, gauges or fires.

**Rule:** sort by severity before the cut, or say above the list what the cut left out, with its severity. A bare count is not enough. A new order must not take away the text or the name of an entry that was shown before: print both groups, or give the new kind a list of its own.

**Why:** US river gauges are sorted by distance, so five gauges with a ✅ stood above "2 additional gauges found" while one of the two was in major flood. Canadian warnings were sorted by time, so a Red one for the point's own zone stood behind ten newer Yellow ones.

**Verify:** `tests/unit/river-unshown-floods.test.ts`, `tests/unit/geomet-alert-order.test.ts`.

**Evidence:** 2026-12-29, safety-review-1231 (S1, S2).

**Status:** active. Related: [G8].

## G433 — NWS `expires` is the end of the message, `ends` is the end of the hazard

**Trigger:** telling a reader until when an NWS alert is in effect.

**Rule:** use the later of the two, and the other one when one is missing or names no certain moment.

**Why:** NWS writes a new message before `expires` while the hazard goes on. On 2026-12-29, 555 of 704 live messages had a later `ends`, by up to 148 hours.

**Verify:** `tests/unit/critical-alert-end.test.ts`.

**Evidence:** 2026-12-29, safety-review-1231 (S5).

**Status:** active. Related: [G4].
## G436 — An Open-Meteo amount belongs to the interval that ends at its stamp

**Trigger:** printing, adding up or choosing hourly or 15-minute values of Open-Meteo by their time.

**Rule:** precipitation, its chance, snowfall and gusts at a stamp are for the hour (or 15 minutes) before it, and so is a weather code of precipitation or a thunderstorm. Temperature, humidity, wind speed and cloud are the values at the stamp. An NWS period starts at its time. Name a row by the start of its interval, or say which values are for the time before. Choose the rows by the clock after the last wait. The end of a printed interval can lie past a clock change that no row label reaches. In a zone with a part hour the hourly label is not the stamp: put it on the clock of the place first (G354), or "the hour that ends at 5 PM" is wrong by 30 or 45 minutes.

**Why:** the 15-minute rain table named each row by the end of its quarter, so a shower stood 15 minutes too late and the first row was over already.

**Evidence:** 2026-12-30, forecast-review-1231 (Open-Meteo's documentation, read that day), `src/utils/hourEnding.ts`, `liveQuarterIndices` (`src/utils/nowcast.ts`).

**Status:** active. Related: [G354]. Not lintable.

## G440 — A wider station search can bring a different set of reports, not only more of them

**Trigger:** asking a second, wider box or list for stations after a first one.

**Rule:** merge the reports by station, keep the newest of each, and choose once at the end from all of them. After a failed request or a row that cannot be read the search is not complete: keep the station at hand and claim nothing about others ("nearest", "no station nearby has reported more recently"). Drop what is out of reach before the choice by age.

**Why:** the second answer can hold an older copy of a report, or lack one that the first had. Choosing for each circle apart had five faults in review.

**Verify:** `tests/unit/metar-search-radius.test.ts`.

**Evidence:** 2026-12-30, forecast-review-1231.

**Status:** active. Related: [G283], [G284].
## G438 — A choice made from the past hides what is about to happen

**Trigger:** choosing a station, a cell or a word ("steady", "minor") from past values, beside a forecast.

**Rule:** when the past is under the limit, let today and the forecast decide. When it is not, keep the choice and name the other place in one line. A word for the trend looks back only, so leave it out beside a rise ahead.

**Why:** the GloFAS cell was chosen by its 31-day mean, so a dry bed in flood was called minor drainage, or was lost to a trickle beside it.

**Verify:** `tests/unit/river-dry-bed-surge.test.ts`.

**Evidence:** 2026-12-30, observed-review-1231, `pickChannelCell` (`src/utils/riverDischarge.ts`).

**Status:** active. Not lintable.

## G441 — A value in memory is not a value in the answer

**Trigger:** leaving a line out because the answer "already has" a greater value, or choosing from a dated series that the text then reads again.

**Rule:** compare only with what this answer prints at this detail. Split a dated series by the local date once, for the choice and the text together. "No day before today" is an empty history, never the whole series, and an absent mean is not 0. Two values that print the same are equal. Read the clock after the last wait. Check a raw grid once at the entry: a damaged cell is an empty slot, and an answer with one never says "none".

**Why:** a neighbour's surge was dropped because the shown cell had a greater peak in a series, or on a day, that no row prints; and yesterday's peak read "from today on" in a stored answer after midnight.

**Verify:** `tests/unit/river-dry-bed-surge.test.ts`.

**Evidence:** 2026-12-30, observed-review-1231, `splitCellDays` (`src/utils/riverDischarge.ts`).

**Status:** active. Related: [G422], [G438].
## G442 — A stored answer for one day ends at local midnight, whatever its lifetime

**Trigger:** caching an answer that the text calls "today".

**Rule:** end it at the first local midnight after the request was sent (`localMidnightsBetween`, `src/utils/pastDays.ts`). Three parts belong to it. (1) The midnight is that of the time zone that the report prints; the zone of the coordinates is only for a report with no readable one. (2) An answer that crossed the midnight on its way, an empty one too, is used once and never written, because it could replace the answer of the new day. (3) The handler tests the day again by the clock after its last wait, because another section can hold the answer over midnight. The words are chosen when it is read, the value when it was asked for.

**Why:** yesterday's pollen stood as "for today" for up to six hours. The other forecasts already lost ended days at read; this one was left out. The first cure tested the day only when it read the cache, in the zone of the coordinates: near a border that was an hour late, a late empty answer hid the new day's pollen for six hours, and a slow section still printed the old day.

**Verify:** `tests/unit/google-pollen-midnight.test.ts`.

**Evidence:** 2026-12-30, foundations-review-1231. Open: whether the `date` in Google's answer is the local day of the place was not measured.

**Status:** active. Related: [G441].
## G439 — A value that nobody gave must not count as agreement, and a blank picture must not count as dry

**Trigger:** a word such as "Good", "High", "none" or "dry" that rests on a count of zero or on an empty picture.

**Rule:** count first who answered (`enoughToCompare`), and name the basis when a part is missing. A member or model whose series is missing for one value is a missing value, not a smaller set: find the set once over all values, and use it for the headline and for every count. Where the source cannot tell "nothing" from "not observed", the text says so (`RADAR_BLANK_SENTENCE`).

**Why:** `wetCount === 0` is true when all models are dry and also when no model gave an amount, so the comparison said "Good" and the ensemble "High". A radar tile is transparent where it is dry and also where there is no radar.

**Verify:** `tests/unit/forecast-spread-missing-values.test.ts`, `tests/unit/imagery-radar-honesty.test.ts`.

**Evidence:** 2026-12-30, other-tools-review-1231.

**Status:** active.

## G437 — A BUFR report has no check sum, and WIS2 has traps of its own

**Trigger:** reading station reports from WIS2 messages, or any BUFR data.

**Rule:** compare the `integrity` hash of the message with the report's bytes before decoding. Read the period (004025) before the first wind speed, because the wind is not always a 10-minute mean. Take the publisher from the topic and test it against the country.

**Why:** 4.8 % of damaged reports still decode, to other values. With the hash, none of 20,000 did.

**Also:** Global Replay's `datetime` filters on the time of publication, not of the observation. Each report comes about three times, once from each global cache. `properties=` cannot ask for `content` (400). Japan's messages have no station number. Chile's names have one and the same byte sequence for every accented letter, so they cannot be repaired. IEM's decoded values for Belarus are wrong by up to 49 °C.

**Evidence:** 2026-12-30, wis2-stations (`src/utils/bufrSynop.ts`, `src/utils/wis2Observations.ts`).

**Status:** active. Not lintable.

## G443 — A daily value stands at the date of its reading, not at the day it measured

**Trigger:** printing or comparing daily highs, lows or precipitation of a station or a model.

**Rule:** find out which hours a date covers, from data as well as from words, and say it. ACIS: ask with `add: 't'` for the hour of the reading (24 is midnight, 0 is midnight or not known, -1 is none). Open-Meteo: a daily value covers the labels 00:00 to 23:00, so for rain, snow and gusts, which are of the hour before the stamp, 23:00 to 23:00 local time.

**Why:** a US volunteer station that is read at 7 AM writes yesterday's high at today's date. The record showed it with no word.

**Evidence:** 2026-12-30, number-audit. 67 days around Minneapolis: the highs of four morning stations fit the airport's day before with 0.99, the same date with 0.80 to 0.84. Open-Meteo: 61 days at 5 places, the labels 00:00 to 23:00 on every day.

**Status:** active. Not lintable.

## G444 — The first hours of a local date are in the storm report file of the day before

**Trigger:** reading SPC storm reports, or any product whose day does not begin at local midnight, for one local date.

**Rule:** read the file of the day before too, take only the reports whose local date is in the range, and let "none" speak only for the hours of its own file.

**Why:** an SPC file runs from 12:00 UTC to 12:00 UTC. A request for December 13 alone read "No storm reports" although hail fell at 3:59 AM that day.

**Evidence:** 2026-12-30, number-audit (Campti, Louisiana; `src/handlers/stormReportsSection.ts`).

**Status:** active. Not lintable.

## G445 — A direction needs its convention as well as its degrees

**Trigger:** printing a direction.

**Rule:** waves and wind are named by where they come from, a current by where it goes; say so where both stand in one answer. A speed of 0 has no direction, although Open-Meteo sends one.

**Evidence:** 2026-12-30, number-audit (Miami: `N (356°)` under the Gulf Stream; Waimea: 0.0 km/h with 90°).

**Status:** active. Not lintable.

## G446 — GeoMet links a next page whenever the rows equal the limit

**Trigger:** reading an OGC API collection of ECCC GeoMet whole.

**Rule:** ask for one row more than the most that can come, and accept the answer only when `numberMatched` equals the rows and there is no `next` link.

**Why:** with `limit` equal to the number of rows the server links a next page that is empty, so a whole answer looks cut.

**Evidence:** 2026-12-30, station-history-ca (`src/utils/ecccDaily.ts`).

**Status:** active. Not lintable.

## G447 — ECCC's daily precipitation is 0 with a flag that says it is not 0

**Trigger:** reading `climate-daily`, or any source with a value and a flag beside it.

**Rule:** read the flag before the value. `C` and `L` stand with a 0 although there was precipitation of an uncertain amount; `A` is an amount of several days, `F` an accumulated and estimated one, `T` a trace, `M` missing, `E` estimated.

**Why:** the 0 alone reads as a dry day.

**Evidence:** 2026-12-30, station-history-ca (Midhurst near Barrie, July 1985).

**Status:** active. Not lintable.

## G448 — tz-lookup cannot tell Canada from the US near the border

**Trigger:** using a zone name as a sign of a country.

**Rule:** do not. For a source that must send nothing for US places, use boxes that hold no land of the other country, measured against real polygons (`geo-tz`), and accept a strip without the feature.

**Why:** its grid is coarse. The zone was that of the other country up to 43 km from the border.

**Evidence:** 2026-12-30, station-history-ca (`ECCC_DAILY_AREA`).

**Status:** active. Not lintable.

## G449 — The hours of a daily value can change on one date, for a whole country, with no sign in the data

**Trigger:** stating the hours of a daily value for an old range.

**Rule:** compare the daily table with the hourly one in several years, not only in the present one, and give no value from before the change.

**Why:** Estonia's daily precipitation covered 06:00 to 06:00 UTC until 30 April 2009 and 18:00 to 18:00 UTC from 1 May 2009 on. No field says so.

**Evidence:** 2026-12-30, station-history-ee (`src/utils/estonianDaily.ts`).

**Status:** active. Not lintable.

## G450 — A table can keep the first value beside its correction

**Trigger:** two rows for one station, day and quantity.

**Rule:** take the one with the later time of publication. The order of the rows says nothing, and a rule that refuses both loses a good day.

**Evidence:** 2026-12-30, station-history-ee (Keskkonnaagentuur's daily table).

**Status:** active. Not lintable.

## G451 — JMA's `0.0` has two meanings, by the kind of station

**Trigger:** reading daily precipitation from the month pages of the Japan Meteorological Agency.

**Rule:** at a main station (number of five digits) `0.0` is less than 0.5 mm and a dry day is `--`; an AMeDAS station (four digits) writes `0.0` for both, so say that it can be either. The two kinds of page have other columns too, so read by the headers, and take a page only when its breadcrumb and its day links name the station, the kind and the month. A page never says that the station moved.

**Evidence:** 2026-12-30, station-history-jp (`src/utils/jmaDaily.ts`).

**Status:** active. Not lintable.

## G452 — A service name is not its averaging period

**Trigger:** saying whether a value is a mean, a sum or the state at a moment.

**Rule:** read the change notices and the metadata of the files behind the service, not the name of the layer. NWS's `ndgd_smoke_sfc_1hr_avg_time` has held instantaneous RAP values since June 2022; the name is from the model before it.

**Evidence:** 2026-12-30, number-leftovers (NWS notice SCN 22-42; the GRIB files are coded as values at a point in time).

**Status:** active. Not lintable.

## G453 — NWS `wavePeriod` is the period of the main waves, beside a height of all waves

**Trigger:** printing or comparing a wave period.

**Rule:** name it as the primary period, and compare it with a buoy's dominant period (`DPD`), never with its average (`APD`).

**Evidence:** 2026-12-30, number-leftovers: at 13 of 15 buoys on both coasts and Hawaii the grid was within 2 s of the dominant period, and 2 to 10 s above the average.

**Status:** active. Not lintable.

## G454 — Open-Meteo counts snow showers twice, and its daily weather code is the highest of any hour

**Found:** 2026-12-30, question tour. **Trigger:** reading `showers_sum`, `snowfall_sum` or the daily `weather_code` of Open-Meteo.

**Rule:** rain plus showers is not the liquid water of a day. `showers_sum` includes showers that fall as snow, and `snowfall_sum` has the same water again (0.7 cm for each mm, 7 in for each in). Compare the parts with `precipitation_sum`. The daily `weather_code` is the highest code of any hour, not the usual sky of the day.

**Why:** Sapporo at -3 °C read `snow 3.9 cm, rain 2.20 mm`: `rain_sum` 0, `showers_sum` 2.2 mm, `snowfall_sum` 3.92 cm, `precipitation_sum` 5.5 mm. The daily code was the highest hourly code on 371 of 371 days in 53 places.

**Status:** active. **Verify:** `npx vitest run tests/unit/precip-type-snow-showers.test.ts`.

## G455 — Open-Meteo's archive has `Asia/Shanghai` in Xinjiang, and we have `Asia/Urumqi`

**Found:** 2026-12-30, small faults. **Trigger:** putting hours that were asked for in UTC on the clock of a place.

**Rule:** near a zone border and in Xinjiang the archive's clock can differ from ours by one or two hours. Where one answer must fit the archive's other days, ask it for its zone (`canHaveOtherClock`, `getArchiveZone`), and name the clock in the text.

**Why:** for three places in Xinjiang the archive named `Asia/Shanghai`. Today's past weather there stood two hours off from that of every other day (433 towns).

**Status:** active. **Verify:** `npx vitest run tests/unit/historical-today-ahead-of-utc.test.ts`. Related: [G359].

## G456 — The open hydrology API of Finland (SYKE) has daily values only

**Found:** 2026-12-30, research. **Trigger:** looking for Finnish river gauges.

**Rule:** `Hydrologiarajapinta` 1.2 has one value for each station and day, stamped 00:00 with no zone. The newest day is there early with flag 108 (momentary values are missing). Never show it as a current reading.

**Status:** active. Not lintable.

## G457 — A zone word in a stamp is a claim, not a fact

South Tyrol's documentation shows only `CET`. Its time series writes `CEST` in summer, and `sensors` was seen in winter only.
Test the word against the zone at that instant and refuse the stamp when they differ: a fixed `CET` in summer would make a
65-minute-old reading look 5 minutes old. One hour a year is not covered: in the repeated hour of October both words are valid.
Seen 2026-12-31 (`southTyrolStampMs`).

## G458 — Discarding the wrong unit can restore an older station value

**Trigger:** picking the newest sample from a list that can repeat a station and quantity.

**Rule:** find the rows by station and quantity first, and keep each dated one in the time order, also when its unit or
value cannot be used: it then means "no value". A row with a value and an unreadable time can be the newest, so it takes
the station away. A fixture that is cut to a few stations can hide this and give false "no station" expectations: keep the
real length when the parser has a minimum.

**Verify:** put a newer row with a null unit beside an older valid one, in both orders. Neither may show the old value.

**Evidence:** South Tyrol, 2026-12-31 (`newestOf` in `src/utils/southTyrolObservations.ts`).

**Status:** active. Related to G408. Not lintable.

## G459 — A single labelled line can still format its neighbours

**Trigger:** joining several publisher strings and counts on one Markdown line.

**Rule:** a fixed label and `singleLineText` protect only the start of the block. Two names can still pair a mark (`~~`, `_`,
a backtick) and strike out or restyle the names between them, and an entity such as `&#124;` shows as the separator. Replace
the marks in each name, and break entities last, because a removed mark can complete one. A check mark in a name would read
as our all-clear.

**Verify:** render `['~~Storm', 'Flood', 'Snow~~']` with strikethrough on. Flood must stay plain, with its count.

**Evidence:** sky-words, 2026-12-30 (`hazardName` in `src/handlers/alertsHandler.ts`). Related to G203 and G233.

**Status:** active. Not lintable.

## G460 — A formatter with a default clock form hides a caller that forgets the setting

**Trigger:** printing a time through `formatInTimezone` or `formatInTimezoneWithZone`, or testing its 24-hour form.

**Rule:** both default to `12h`, so a call without `timeFormat` compiles, passes every test and prints `9:00 PM` on a
24-hour server. Pass the clock at every new call. In the test, pin each 12-hour line as literal text first: a comparison that
only converts the 12-hour answer lets a line through that was in 24-hour form all along. Keep the publisher's own prose out of
the conversion. Midnight must read `00:00`, never `24:00`.

**Verify:** fix `'24h'` at the `Ends` line of `src/handlers/alertsHandler.ts`; `tests/unit/alert-clock-format.test.ts` goes red.

**Evidence:** US alert times and the alert banner, 2026-12-30 (v1.152.1).

**Status:** active. Not lintable.

## G461 — A date with no year belongs to the year nearest to its message, not to the next one

**Trigger:** reading a month and day with no year from an upstream message (`Dec 31`), and giving it a year.

**Rule:** take the year that puts the month nearest to the message's own time. "An earlier month than the issue is next year" is
right for a December message that lists January, and wrong for a message of 1 January that still lists 31 December, or one of 1
February that lists 31 January: the finished day comes back a year ahead.

**Verify:** `tests/unit/swpc-alerts.test.ts`, a watch issued 2027-01-01 00:10Z and one of 2027-02-01.

**Evidence:** NOAA SWPC watch days (`src/utils/swpcAlerts.ts`), 2026-12-31. The trigger message is made up. Related to [G280].

**Status:** active. Not lintable.

## G462 — A low visibility does not tell its cause

**Trigger:** putting a weather word beside a number (visibility, humidity, cloud height).

**Rule:** name fog, mist or haze only when the report's own weather does, or names nothing. Snow, rain, smoke and dust hide the
view too.

**Why:** the word came from the number alone, so `Light Snow` stood above `0.8 miles (fog)`. In 6 hours of METARs, 22 of 134 with
a visibility under 3 miles named another cause and no fitting fog, mist or haze.

**Verify:** `tests/unit/visibility-word.test.ts`.

**Evidence:** KDUB and PACD, 2026-12-31 (`visibilityWord` in `src/handlers/currentConditionsHandler.ts`).

**Status:** active. Not lintable.

## G463 — Text made for a calendar date needs a place on a list of day and night periods

**Trigger:** attaching a line for a date to the NOAA daily forecast, which has day and night periods.

**Rule:** the last night reaches into a date that has no period of its own. Give its lines a place under that night, for the hours
that belong to it, and test with `days: 1`.

**Verify:** `tests/unit/forecast-last-night-frostbite.test.ts`.

**Evidence:** the frostbite line of the coming night was missing (`src/handlers/forecastHandler.ts`), 2026-12-31.

**Status:** active. Not lintable.

## G464 — A decoded line can say less than the raw text beside it

**Trigger:** printing the decoded fields of a SIGMET, a pilot report or a TAF.

**Rule:** compare the decoded line with the raw text over a whole live file before you trust it. A decoder can drop a word
(`TOP ABV FL490` gives the same `top` as `TOP FL490`), put a second value in a numbered field (`tbInt2`), or leave a height empty.
A dropped word must not turn into a limit, and a missing height must not turn into "none".

**Verify:** `tests/unit/aviation-hazards.test.ts`, `pilot-reports.test.ts`, `aviation-weather-handler.test.ts`.

**Evidence:** 8 of 151 SIGMETs and 3 of 387 pilot reports, 2026-12-31.

**Status:** active. Not lintable.

## G465 — The last date of one file says nothing about another file's copy

**Trigger:** using what one file, station or product shows to skip the request for another one.

**Rule:** a file's last date describes that copy only. Each file has its own cache age, so one copy can still show last year's cutoff
while its neighbour already has the answer. Look at what was read already before you skip anything.

**Why:** a shortcut for MeteoSwiss in January ([G280]) read one history and skipped the other stations. After the yearly rewrite, a
copy of the first station from before it hid the valid days of the second one for up to 24 hours, with nothing said.

**Verify:** load only the nearest station before a made-up rewrite, move the clock on by an hour, and ask for the missing year.

**Evidence:** outside review of year-change (B1, B2), 2026-12-31. The shortcut was taken out before any release.

**Status:** active. Not lintable. Related: [G280], [G306].

## G466 — A limit on a list needs its order of reading checked too

**Trigger:** reading at most N documents of a list, or stopping by the clock.

**Rule:** decide what a limit leaves out. Read the most severe first. What has an unknown severity must not come
last, where it is the first to be cut, nor in front of all others: many slow ones then block a severe one. Read them in turn. Measure what is left out by running the reader on a saved list, not by cutting the raw file.

**Why:** on 2026-12-31 the short MeteoAlarm list of Switzerland named 267 warnings and the limit was 200. Cutting the raw file gave 24
Severe among the 67 left out; the reader sorts first, and had left out 67 Moderate.

**Verify:** a list longer than the limit, with the extreme and the unknown ones at its end: both are read.

**Evidence:** `readOrder` in `src/utils/meteoAlarmIndex.ts`, plan `storm-day-list`.

**Status:** active. Not lintable. Related: [G311].

## Graveyard

*(When an entry's trap is refactored away, move it here with the reason and the
commit that removed it — never delete, never renumber.)*

## G177 — A `maxRedirects: 0` client times out at 5 s on a silent direct connection, and the message names `API_TIMEOUT_MS`

**Retired:** 2026-11-27, by native-transport-connect-timeout (`92307ad`). `withRequestDeadline` now hands a non-tunnelled `maxRedirects: 0` request with no caller agent a shared keep-alive agent with `timeout: CONNECT_TIMEOUT_MS` (5 s), so the 5 s is the server's, not Node's. Measured against `10.255.255.1` (QA `qa-native-transport-connect-timeout.md`): on `main` @ `006b333` a native request with Node's global agent replaced by one with no timeout ran to the full 12 s; on the branch it cut at 5,012 ms either way, and a connected server that never answers still ran to the request's own timeout (`tests/integration/http-deadline-native-agent.test.ts`). **What survives:** time a timeout against a real direct black hole as well as through a proxy, and read the elapsed time rather than the message. A proxy probe models only the tunnel path, which keeps its own per-request agent and waits the full `API_TIMEOUT_MS`. Since upstream-response-bounds (`36c55ee`, 2026-11-27), no `src/` client uses follow-redirects, so every non-tunnelled request gets the 5 s connect cut. The 5 s cuts the connect phase only.

**Trigger:** measuring or reasoning about how long a request to an unresponsive upstream takes,
in a service whose `axios.create` sets `maxRedirects: 0` (`jma`, `environmentAgency`, `basemap`,
`nationalCap`, `rainviewer`, `ncei`, `metno`); or modelling an outage with a loopback
black-hole proxy (`HTTPS_PROXY` at a socket that never answers).

**Rule:** time a timeout against a real direct black hole as well as through a proxy, and read
the elapsed time rather than the message. A proxy probe models the `withRequestDeadline` path only.
Do not write "fails at the configured timeout" into a CHANGELOG or a QA verdict for these
services until a direct probe shows it.

**Why:** with `maxRedirects: 0`, axios uses Node's native `https` and `https.globalAgent`. On
Node 22 that agent has `keepAlive: true, timeout: 5000`, so a socket silent for 5 s is cut at 5 s,
and axios rejects with its own `ECONNABORTED` / `timeout of 30000ms exceeded`. Through
`HTTPS_PROXY`, `withRequestDeadline` hands the request a per-request tunnel agent instead, so the
same request waits the full `API_TIMEOUT_MS`. The two probes disagree by a factor of six, and the
message text agrees with the wrong one.

**Verify:** `node -e "console.log(require('https').globalAgent.options.timeout)"` prints `5000`.
Then an axios instance with `{ timeout: 30000, maxRedirects: 0 }` against a black-holed host
rejects at about 5 s, and without `maxRedirects: 0` at about 30 s.

**Evidence:** 2026-11-27, `national-cap-timeout-no-retry` T3 (`qa-national-cap-timeout-no-retry.md`
section 2). The proxy black hole gave 40.0 s → 30.0 s for `getWarnings('ph')`; PAGASA was
black-holed live, and the same call took 24.7 s → 5.0 s. The first CHANGELOG bullet (`72c3c88`)
quoted the proxy figures and was corrected in `303c867`.

**Status:** retired (see the top of this entry; the Hardening row shipped in v1.36.5). Lint candidate:
none. Related: [G114], [G175], [G178].

## G26 — The repo's own `.env` means a probe from the repo root is not testing the default configuration

**Retired:** 2026-11-27, by env-file-explicit-path (`5e76939`). Both entries now import `src/config/envFile.ts` in place of `dotenv/config`, and it reads a `.env` only from the path in `DOTENV_CONFIG_PATH`, never from cwd. A dist spawned from the repo root therefore runs the default configuration: this entry's Verify line gave **17 vs 6** on `main` @ `2872aad` and **6 vs 6** on the branch (QA `qa-env-file-explicit-path.md`). **What survives:** `npm run dev` *does* load the repo `.env`, through `scripts/dev-entry.mjs`, which names it in `DOTENV_CONFIG_PATH` when none is set. So a default-configuration probe still spawns the built dist, never the dev script. A shell that **exports** `DOTENV_CONFIG_PATH` configures every child that inherits it, so delete it from a probe's env as you would any other variable. The two paragraphs that were not about dotenv (the fresh home per process, and the clean environment's `basic` preset) moved to [G173].

**Trigger:** verifying **default-configuration** behaviour of the built dist —
the default tool preset, default units, default log level, analytics off — by
spawning `node dist/index.js` and unsetting the relevant variable.

**Rule:** unsetting the variable in the child env is **not enough**.
`src/index.ts` imports `dotenv/config`, which reads `.env` from the **process's
cwd**, so a server spawned from the repo root silently inherits the repo's own
gitignored `.env`. To probe a default install, spawn the dist with **cwd set
outside the repo** *and* delete the variables from the child env. Assert the
default you expected before reading anything else — `tools/list` is the cheap
check for the preset.

**Why:** the repo `.env` sets `ENABLED_TOOLS`, `LOG_LEVEL` and the `ANALYTICS_*`
trio. A G19 check of "does `get_weather_summary`'s lightning section work on a
default install?", run from the repo root with `ENABLED_TOOLS` deleted from the
child env, reported **17 tools exposed** — the `full` preset — so it exercised
the very configuration the check exists to look past, and its green result meant
nothing. Run again from a temp cwd it reported **6 tools**, with
`get_lightning_activity` absent and `get_weather_summary` present: the actual
claim G19 makes, actually tested. This is the same hazard as [G10]'s
key-propagation half seen from the other side — there a base worktree has *no*
`.env` and silently runs keyless; here the repo root *has* one and silently runs
configured. Both come from dotenv resolving per-process cwd.

**Verify:** spawn the built dist twice with `ENABLED_TOOLS` deleted from the
child environment — once with `cwd` at the repo root, once with `cwd` at a fresh
temp directory — and compare `tools/list` counts. 17 vs 6 is the trap.

**Evidence:** 2026-08-25 (`99ba469`, lightning-safe-message-coherence T5) — the
first summary probe reported `tools exposed: 17 | get_lightning_activity present:
true` while claiming to test the `basic` preset, in which that tool is absent.

**The cheapest fix is often to not import the importer at all, 2026-08-29**
(`17b2699`, issue-86 T3). `dotenv/config` has exactly **one** importer in this
tree — `src/index.ts:9` — so a verification driver that imports a *handler* and
its services directly (`dist/handlers/riverConditionsHandler.js`) never loads
`.env` on either side, whatever cwd it runs from. That closes this entry and
[G10]'s key-propagation half **by construction** rather than by remembering to
scrub or forward the child environment, and it lets per-call parameters carry the
axis under test (`units` as an argument, not `WEATHER_UNITS` in the environment).
The technique only applies when the entry point you need is reachable below
`src/index.ts`; a probe of the **server's** own defaults — the tool preset, the
`tools/list` count — still has to spawn `dist/index.js` and still needs the
temp-cwd discipline above. Check the importer set (`grep -rn dotenv src/`) rather
than assuming it is still one file.

**Status:** active, **extended 2026-08-29**; **fresh-home paragraph revised 2026-09-30** (analytics-salt-gate — the salt is now generated only for an enabled `detailed` config, so the first-run precondition exists only in probes run that way; the rule is unchanged); **revised again 2026-10-01** (analytics-salt-empty-file — an empty or whitespace-only salt file is now replaced, so a home pre-seeded with an empty file also produces the first-run line; the rule is unchanged); **preset paragraph added 2026-10-01** (same plan, `5472546` probe). **Verify line re-run 2026-08-27** (wildfire band-rounding
T3): the live probe spawned the built dist from a temp cwd with `ENABLED_TOOLS`
**unset** and got **6 tools, `get_wildfire_info` absent**, against the 17 a
repo-root spawn reports — run as an explicit control *before* the keyed and
keyless FIRMS probes beside it, so the isolation was proven rather than assumed.
**Re-run 2026-08-25** (`3d85370`, issue-80
lightning band rounding T4): repo-root cwd reported **17** tools, temp cwd
reported **6**. **Re-run again 2026-08-26** (`6c75bcc`,
issue-78-log-level-numeric T4), this time on the `LOG_LEVEL` half the entry
names: same 17-vs-6 tool split, and with `LOG_LEVEL` deleted from the child env
the repo-root spawn ran at **DEBUG** (the repo `.env:19`) while the temp-cwd
spawn ran at **INFO**. Had the probe stayed at the repo root it would have
"confirmed" a default install logs DEBUG. The trap is intact and unchanged. **Re-run 2026-08-27** (`1501080`, issue-82 display-band-coherence T7): temp cwd with
`ENABLED_TOOLS` unset reported **6** tools against **17** from the repo root, run as an
explicit control before any live read. The finding that made it worth running here:
`get_air_quality` is **absent** from that default preset while `get_weather_summary` is
**present**, so the summary is the *only* way a default install reaches the air-quality
rendering under test — the same [G19] asymmetry this entry's 2026-08-25 evidence found
for lightning, now on a second tool. Related: [G10] (the same
dotenv-cwd hazard, inverted), [G19] (the check this defeats). Lint candidate — a
probe helper that always spawns from a clean temp cwd would close it
mechanically.

---

## G64 — `publish.yml` runs the live-network integration files, so an upstream refusing GitHub's runner fails the publish after the tag and release page already exist

**Retired:** 2026-11-13, by live-test-isolation (`9bfcc76`, with the file move in T1). `publish.yml`'s `npm test` is now the offline unit + integration gate, and the live-network files moved to `tests/live/`, which no workflow runs. An upstream refusing the runner can no longer fail the publish. **Successor rule:** the recovery still holds for any red `Test` step — read which step failed, confirm with `npm view` that nothing published, then `gh run rerun` the same run. A red `Test` in `publish.yml` is now a real failure, or an offline integration file that misbehaves on a GitHub runner.

**Trigger:** a red `publish.yml` whose failing step is `Test`, on a file under
`tests/integration/` that makes live calls (`safety-hazards`, `global-rivers`,
`visualization-lightning`, `almanac`, `error-recovery`), while the local gate
passed on the same commit.

**Rule:** read which step went red before deciding anything. If `Test` failed
and the `Publish to npm` step never ran, nothing is published — confirm with
`npm view @dangahagan/weather-mcp version` — and `gh run rerun <id>` on the
**same run** is the safe recovery: it re-executes the same tag, and the
workflow's `Skip if version already published` guard makes a duplicate
harmless. Do not bump the version and do not `npm publish` by hand. If instead
`Publish to npm` ran, this is [G39]'s territory, not this entry's. Expect to
rerun more than once: an upstream refusing the runner's address range does not
clear in five minutes.

**Why:** the local gate and the CI gate are the same `npm test`, but they run
from different networks. NOAA NWPS answered this machine in 0.26 s while
refusing the GitHub runner (`NOAA API is currently unavailable` →
`falling back to full gauge catalog download (heavy path)`), and the heavy
fallback alone outlasts the 60 s per-test budget. The tag push is the publish
trigger and `gh release create` had already run, so the visible artefacts of a
release existed before the package did — the half-published state `/release`
step 7 warns about.

**Update 2026-11-10** (`34ec78d`, river-gauge-staleness T1): the NWPS heavy
fallback named in **Why** is removed. A refused bounding-box request now fails
at once as the river error result (`isError: true`) instead of starting a 13 MB
download, so on `safety-hazards.test.ts` the symptom should change from a 60 s
timeout to a fast assertion failure. The log line `NWPS bounding box query
failed` no longer exists; grep for `currently unavailable` or `Rate limit`.

**Verify:** `gh run view <id> --log-failed | grep -E 'NWPS bounding box query
failed|currently unavailable'` names the upstream; `npm view
@dangahagan/weather-mcp version` still reports the previous version.

**Evidence:** 2026-09-02, v1.25.17 (run `33589180098`). Attempts at 04:00Z and
04:06Z both timed out at `tests/integration/safety-hazards.test.ts:146`
(`should clamp radius to valid range`, a live St. Louis NWPS query) after the
bbox call was refused; the third rerun at ~04:09Z passed and published
`1.25.17` at 04:11:40Z. The release's diff touched neither
`riverConditionsHandler.ts` nor `noaa.ts`.

**Evidence (second occurrence):** 2026-09-18, v1.31.2 (run `35372699372`). The
first attempt failed at `tests/integration/visualization-lightning.test.ts:215`
(`Test timed out in 15000ms`, a live Blitzortung MQTT query for Tokyo); one
`gh run rerun --failed` published `1.31.2` cleanly. Two things make this the
cleanest confirmation of the entry so far: the **CI run on the identical commit
passed** while the publish run failed, minutes apart — so the two gates ran the
same code over different networks and disagreed — and the release's diff
changed **no** file under `tests/integration/` at all. A different upstream and
a different file from the 2026-09-02 case, so the trap is the live-network
files as a class, not NWPS specifically.

**Evidence (third occurrence):** 2026-09-19, v1.31.3 (run `35440419782`). The
first attempt failed at `tests/integration/safety-hazards.test.ts:146` again —
the *same* file, test and 60 s budget as 2026-09-02 — and one
`gh run rerun --failed` published `1.31.3` cleanly. The full-suite gate had
passed **twice locally** on the same tree minutes earlier (150 files, 3,582
tests, once on the branch and once on the merge commit `780c6cd`), and the `CI`
run on that identical commit was green, so for the second release running the
two gates disagreed over nothing but the network. The release's diff touched a
schema literal, a comment, a new unit test and docs: no path whatsoever to
river conditions. **The recurrence rate is now the finding.** Three occurrences
across 17 releases, two of them in the last two days, and the step order is the
same every time — `Test` red, `Skip if version already published` /
`Publish to npm` / `Verify publication` all **skipped**, `npm view` still on the
previous version. That the recovery is reliable is not an argument for leaving
it: every occurrence spends a release's tag and release page before the package
exists.

**Status:** retired 2026-11-13 (see above). The structural fix it asked for —
excluding the live-network files from the publish gate — is what retired it.
Related: [G39] (red *after* a successful publish — the opposite half), [G9].

---

## G71 — `publish.yml` gates the npm publish on the *whole* suite, so a third-party outage fails a release that CI just certified green

**Retired:** 2026-11-13, by live-test-isolation (`9bfcc76`). CI and `publish.yml` now run the same `npm test` (unit + integration, offline), so the publish gate is no longer stronger than the CI gate, and no third-party broker has a veto over shipping. **Successor rule:** the two Test steps still must not drift apart — `grep -n 'run:' .github/workflows/ci.yml .github/workflows/publish.yml` should show `npm test` in both.

**Trigger:** pushing a `vX.Y.Z` tag and finding `publish.yml` red at the **Test**
step, on a commit whose CI run passed.

**Rule:** a red publish run is not evidence the diff is bad. Read *which step*
failed, then check what that step actually runs. `ci.yml:33` runs
`npx vitest run tests/unit` — 110 deterministic files. `publish.yml:54` runs
`npm test`, which is bare `vitest run` and therefore includes
`tests/integration/`, where several files open real network connections. The two
gates are **not the same gate**, so "CI is green" says nothing about whether the
publish will pass. Before reacting, confirm from the registry whether anything
published ([G39], [G55]): if `latest` is still the previous version, nothing
shipped and re-running the failed job is the correct recovery — `publish.yml`
carries a `Skip if version already published` step, so a re-run after a *real*
publish is refused rather than duplicating one.

**Why:** the publish is gated on a GitHub runner completing a live MQTT
connection to a third-party broker — `mqtt://blitzortung.ha.sed.pl:1883` — and
receiving traffic inside a 15-second vitest timeout. Nothing about that is under
this project's control, it is unrelated to whatever the release changes, and it
gets a veto over shipping. The asymmetry is the trap: the workflow that decides
whether code is correct is strictly weaker than the workflow that decides
whether it ships, so the stronger gate is the one nobody watches until a release
stalls on it.

**Verify:** `grep -n 'run:' .github/workflows/ci.yml .github/workflows/publish.yml`
and compare the two Test steps. They differ.

**Evidence:** v1.26.0, 2026-09-03. Run 33698838722 failed at **Test** with two
timeouts in `tests/integration/visualization-lightning.test.ts` (`:145`, `:168`),
both `Error: Test timed out in 15000ms` after
`Connecting to Blitzortung MQTT broker`. The CI run on the identical commit
(`d2b0242`, 33698801825) had passed minutes earlier because it runs unit tests
only. The merge commit's tree hash was byte-identical to the already-green branch
tip (`30781b6d`), and `git diff v1.25.18..main` over
`visualization-lightning.test.ts`, `lightningHandler.ts` and `blitzortung.ts` was
**empty** — the release did not touch the lightning path at all. Locally the same
suite ran green twice and red twice against that same tree. `npm view` confirmed
`latest` was still `1.25.18`, so nothing had published; re-running the failed job
alone published cleanly in 3m20s with no code change. `publish.yml` has failed
this way before — v1.25.12, 2026-08-29.

**Status:** retired 2026-11-13 (see above). The fix it named — gate the publish
on the same offline set as CI — is what retired it. Related: [G39] and the
retired [G55] (both about reading a red publish run correctly, in the opposite
direction — a *successful* publish reported red).

---

## G150 — Aborting an axios request behind a silent CONNECT proxy settles it but leaks the proxy socket

**Retired:** 2026-10-21, by the proxy-socket-release plan (`130f1a7`, `19a8f6a`). The deadline's signal now reaches a per-request tunnel agent (`src/utils/proxyTunnel.ts`) that destroys the pending CONNECT socket; the KNOWN LIMITATION row is now the release's lock ("the child exits 0 after the deadline, and the proxy sees its socket close"). **Successor rule:** the cancel hook for a pre-socket request is the deadline's signal, not the request — Node emits no event on a request destroyed before it has a socket, so an agent hooked on the request leaks the same way (measured, design row E). Live: base held two more descriptors per timed-out `get_forecast` (21 → 31 over five calls); the branch stayed at 21.

**Trigger:** adding a deadline, `signal` or abort to an axios request that can go through
`HTTPS_PROXY`, or an explicit `proxy` config, to an `https` target. Or a test that expects a
process to exit after such a request times out.

**Rule:** treat the request and the proxy socket as two things. A deadline can settle the
request: `withRequestDeadline` rejects with `ECONNABORTED` on time. It cannot release the CONNECT
socket that axios's tunnelling agent is still waiting on, and that socket keeps the process alive
until the proxy closes it. Do not claim that "the abort releases the socket", and do not assert
that a short-lived process exits on that path. Pin the limitation instead.

**Why:** axios 1.20 tunnels HTTPS through its own bundled `https-proxy-agent` 5.0.1
(`node_modules/axios/lib/adapters/http.js:84-180`), for the environment and the explicit-`proxy`
path alike: both send `CONNECT host:443`. `HttpsProxyAgent.callback()`
(`node_modules/https-proxy-agent/dist/agent.js:84-110`) opens the proxy socket and awaits the
CONNECT reply with no cancellation. agent-base 6.0.2 has no hook that `req.destroy()` reaches
before a socket is handed over. A long-lived server leaks one file descriptor per hung request until
the proxy times it out.

**Verify:** `tests/integration/http-deadline-proxy.test.ts` "KNOWN LIMITATION: the child outlives
the settled request". The child is still alive 1 s after printing `ECONNABORTED`. When that row
goes red, upstream releases the socket: flip it to assert exit 0, and retire this entry.

**Evidence:** 2026-10-19, http-request-deadline T3 (`0e76f7a`). The T3 subagent stopped at the
positive control, and the orchestrator reproduced it: wrapped, the request settled at 506 ms, and
`getActiveResourcesInfo()` 1 s later still listed a `TCPSocketWrap`. The module header claim was
corrected in the same commit.

**Status:** retired 2026-10-21 (see above). Related: [G148], [G114].

---

## G129 — An Open-Meteo retry predicate that string-matches error messages never matches the errors the interceptor throws

**Retired:** 2026-10-02, by the retry-predicate-by-class plan (`9e4cd03` Open-Meteo, `204eca0` NOAA). Both services' retry ladders now decide by error class through `isTransientFailure` (`ServiceUnavailableError` unless `causeCode` is `ECONNABORTED`, else `isRetryableError`) and never read `error.message`; `tests/unit/retry-by-class.test.ts` (`58a9679`) pins it at the interceptor seam. The Verify line below stays true of the *messages* and is kept as the record of what they were. The last live instance of the shape — `src/services/geomet.ts`, whose `handleError` forwarded upstream `message` text past the same substring predicate — moved to a class-keyed `GeoMetRequestError.transient` decision in `335328e` (geomet-retry-predicate), with a timeout likewise not retried.

**Trigger:** adding or relying on a retry loop in `src/services/openmeteo.ts` (`makeRequest`, `makeRequestToForecast`, `makeNowcastRequest`, and their siblings), or writing a test that expects one of them to retry a 429, a 5xx or a timeout.

**Rule:** do not assume the loop retries anything that came through `handleError`. Each loop retries only when `error.message` contains lowercase `rate limit`, `server error` or `timed out`. The response interceptor turns every axios failure into a typed error first, and those messages are `"Rate limit exceeded for OpenMeteo"` (capital R) and `"OpenMeteo API is currently unavailable"`. Neither matches. A test that wants to exercise the retry path has to reject with a raw `Error` whose message contains one of the substrings. A test that rejects with a typed error proves the "no retry" path. Say which one you are pinning.

**Why:** the predicate and the error classes were written separately, and nothing exercised them together through the interceptor. Every unit test that "covers" the retry stubs a private seam with a hand-written message, so the suite stays green while production never retries a 429 or a 503 on any Open-Meteo call. Fixing the predicate changes the latency and request count of every Open-Meteo tool on failure, so it is a behaviour change for its own plan, not a drive-by.

**Verify:** `node -e "import('./dist/errors/ApiError.js').then(m=>console.log(new m.RateLimitError('OpenMeteo').message, '|', new m.ServiceUnavailableError('OpenMeteo', new Error('x')).message))"` — while neither message contains a predicate substring, this entry holds.

**Evidence:** 2026-10-01, minutely-nowcast T2 (`40d3345`). The plan's "same retry policy as hourly" test expected four calls for a `ServiceUnavailableError` and got one. `tests/unit/openmeteo-nowcast.test.ts` now pins both halves: a typed error is not retried, and a raw `server error` message is retried 1 + `maxRetries` times.

**Status:** retired 2026-10-02 (see above). Related: [G70] (wrong seam), [G115].

---

## G122 — Timer reservations coalesce into simultaneous starts when the event loop delivers overdue timers together

**Retired:** 2026-09-30, by the spacer-wake-recheck plan (`e4ec0e3`, `fix: Re-check the actual start on wake so overdue spacer timers cannot dispatch together`). The spacer re-checks the last actual start on every wake, so coalesced timers no longer dispatch together. Its Verify line, run on the built dist, gave `main` gaps of `[~2100, 0]` and a branch minimum of 1000.6 ms (`.devdocs/qa-spacer-wake-recheck.md`).

**Trigger:** a rate spacer reserves absolute future slots and gives every caller an independent `setTimeout(slot - now)`, while claiming to space actual request starts — today `RequestSpacer` (`src/utils/requestSpacer.ts`), which carries Nominatim's shared 1 req/s budget.

**Rule:** a spacer that claims spacing of *actual* starts must re-check on wake: compare the real (monotonic) time with the previous actual start plus the interval, and sleep the remainder before recording the start. Serialize only permit acquisition, never request completion. Test a delayed or coalesced wakeup, not just the requested sleep durations. Until that lands, describe the guarantee as spacing under normal scheduling, never as an absolute "at least N ms apart".

**Why:** if the event loop is blocked past two deadlines, Node delivers both overdue timers in the same turn. Both promises resolve and both callers dispatch together, even though their requested sleeps differed. A test asserting `[1000, 2000]` sleep arguments stays green while the upstream sees a 0 ms gap. The reservation fixes [G20]'s duplicate *nominal* slots, not coalesced *actual* starts.

**Verify:** reserve three 1,000 ms permits, let the first dispatch, block the event loop from 500 ms until after 2,000 ms, and record the real dispatch times. On `7688147`, `NominatimService.client.get` starts were `[8, 2601, 2601]` ms, gaps `[2593, 0]`.

**Evidence:** 2026-09-29, geocoding-rate-budget diff review (codex-B1), against `7688147`. Deferred by Dan to a follow-up (ROADMAP Hardening); the CHANGELOG entry was qualified in the same branch. The residual needs a synchronous stall of at least one interval, and the coalesced pair follows at least one interval of silence, so the sustained rate still stays within budget.

**Status:** retired 2026-09-30 (see above). Related: [G20], [G45] (the current tests observe the requested sleep, the wrong layer), [G114] (a timer's liveness is not its punctuality).

---

## G86 — A captured example stamps the version in `package.json` at capture time, which is never the version it ships under

**Retired:** 2026-09-27, by the japan-alerts-example plan (`docs: Stamp captured examples with the capture date only`) — the stamp no longer names a version, so there is no version to misread. Dan's decision of 2026-09-26.

**Trigger:** reading a version number inside `examples/`, or deciding whether
`npm run examples` needs to run during `/release`.

**Rule:** `scripts/capture-examples.mjs:326` interpolates
`require('./package.json').version` into each file's `*Captured <date> with
weather-mcp v<version>*` footer. During feature work that is the **previous**
release's number — the code that rendered the output is unreleased and has no
number yet — and after `/release` bumps the version it is stale in the other
direction unless the captures are regenerated, which drifts every file against
live upstreams. Read the stamp as *"captured on this date, from a tree at
roughly this version"*, never as a claim that the shipped release renders it.
The stamps across `examples/` are legitimately mixed and are not a defect.

**Why:** it invites two opposite wrong conclusions. A reader who trusts the
stamp will check out the named tag, find code that cannot produce the captured
output, and conclude the example is fabricated. A release operator who tries to
fix it by regenerating pays fresh live drift across every capture — and here
specifically reintroduces trailing-whitespace bytes, because
`forecastHandler.ts:624` renders `${period.windSpeed} ${period.windDirection}`
and NOAA sends an empty direction at 0 mph, so `git diff --check` goes red.

**Verify:**

```bash
grep -rn 'Captured .* with weather-mcp v' examples/ | sed 's/.*weather-mcp //'
```

More than one version across the set is the normal, expected state.

**Evidence:** 2026-09-08, `codex-MINOR-2` on the forecast-auto-source-contract
diff review, deferred at triage and dispositioned at `/release` v1.29.0 as
**ship as captured**. `git show v1.28.1:src/handlers/forecastHandler.ts` still
reads the dead `properties.updated`, so the two files stamped `v1.28.1` quote
output that tag cannot render; the other seven read `v1.25.18`.

**Status:** retired. Related: [G12] (the doc anchors a release rewrites),
[G11] (read the real output). Not lintable — the stamp is honest about capture
time and wrong only if read as a release claim.

---

## G12 — `check-doc-versions.sh` validates fewer test-count and tool-count sites than `update-docs-for-release.sh` rewrites

**Retired:** 2026-09-11, closed by the issue-88 **site half**
([weather-mcp#88](https://github.com/weather-mcp/weather-mcp/issues/88)) — the plan that built one
shared site table in `scripts/lib/derived-facts.mjs` and made both release scripts read it. This
entry's own Status line named the condition: *"anchoring a check on `Run all [0-9,]+ tests` and one
on `docs/README.md`'s count would close both gaps mechanically and let this entry retire"*. Both
are now rows in that table, and the tool-count gap this entry was widened to cover closes with
them: **every site the writer rewrites is a row the checker validates** — twenty-one rows in eleven
files, where the checker previously validated nine of the writer's sixteen.

All **four** consumers the entry called unmanaged are now rows. The two it named —
`examples/README.md:22` and `.env.example:21` — and two it never found, one link out from
`README.md:6`'s own test badge: `docs/testing/TEST_SUITE_README.md` (twice) and
`docs/publishing/PUBLISHING.md`. Both were stale by more than 2,000 tests when the plan started
(`1,070` and `446` against a real 3,339), which is this entry's thesis holding in a place the entry
itself never looked.

**The v1.14.0 Evidence paragraph below is the reason the table is per-site rather than per-fact.**
One pattern per fact applied globally is exactly the mechanism that rewrote a correct `6 tools`
preset sentence into `17 tools` on the front page; anchoring each row to its own sentence, and
requiring each to match **exactly once**, is what makes a preset count unreachable by the total's
rewrite. Proven live 2026-09-11 (T6 E4): under an injected eighteenth tool, `docs/TOOLS.md:3` moved
17 → 18 while `:5` stayed at `6 tools`.

**The entry's standing lesson is now enforced by a test rather than by a Verify line.** *An entry
enumerating sites can be incomplete as easily as stale, so re-derive the list from
`update-docs-for-release.sh`* is `tests/unit/derived-facts.test.ts` **contract 2** — *every row
matches its real file exactly once* — which goes red the moment a site is reworded, duplicated or
drifts out of the table. That is also why the lesson outlived the entry: re-deriving from the
writer, as the entry advised, would still have missed all four of the unmanaged consumers above,
because the writer never rewrote them either.

**Trigger:** any change that moves the test count — i.e. every commit that adds
or removes a test — or the tool count, i.e. every commit that adds or removes a
tool.

**Rule:** when the count moves, **five** places change: `README.md`'s shields
badge (line ~6), `README.md`'s "N tests" body line (~61), `README.md`'s
`npm test` comment (~381), `CLAUDE.md`'s **Test Coverage** line (~579), and
`docs/README.md`'s **Test Coverage** line (~78).
`update-docs-for-release.sh` rewrites all five; the checker validates only
three. **Two are unvalidated — the `npm test` comment and `docs/README.md`** —
so read both back by eye after any hand-edit, and never infer either from a
green checker.

**Why:** two separate gaps. The checker's README test-count grep
(`[0-9,]+ (automated )?tests`) takes `head -1`, which lands on the body line at
~61 and never reaches the `Run all N tests` comment 320 lines further down. And
the script reads `docs/README.md` only for `Current Version:` (`:36-46`) — it has
exactly three test-count checks (`:83` README body, `:92` `CLAUDE.md`, `:101`
the badge) and never looks at that file's count at all. Both failures are silent
and read as success: `✅ README.md test count` while the comment is stale, and no
line at all about `docs/README.md`. `docs/README.md` is the more insidious of the
two, because `update-docs-for-release.sh:234-237` silently repairs it at the next
release — so the inconsistency is invisible until someone reads the file.

**The tool count has the same shape, and the asymmetry is worse.** Measured
2026-09-09 — re-measure rather than copying these; they moved once already on
the very branch that widened this entry. The writer rewrites `README.md` with a
global substitution (`grep -oE '\b[0-9]+ tools\b' README.md | wc -l` occurrences
— **6**, and 7 before the correction recorded in Evidence below), plus exactly
one site each in `CLAUDE.md`, `docs/TOOLS.md`, `package.json`, `server.json` and
`.github/social-preview.html`. Eleven sites. The checker validates **one
occurrence per file** across six files (`head -1` inside `check_tool_count`), so
**six of eleven are validated and the README's other five are not.** A wrong
number in any of those five reads as a clean run.

Two things this plan **closed**, so do not re-file them: the derivation is now a
single module (`scripts/lib/derived-facts.mjs`) reading `TOOL_NAMES` in
`src/config/tools.ts`, rather than three private greps over `src/index.ts`; and
a drift between that array and the derivation is now a **red test**
(`tests/unit/derived-facts.test.ts`). What stays open is the site table — issue
#88's remaining half — which is what this entry is about.

**Two tool-count consumers neither script manages at all.**
`examples/README.md:22` (*"All 17 tools appear across these examples"*) and
`.env.example:21` (*"All 10 tools…"*) both state a tool count, and neither the
writer nor the checker reads either file. `examples/README.md` happens to be
right today. `.env.example` is stale from v1.5.0 and wrong in four places: `:15`
calls `basic` five tools, `:17` omits `get_weather_summary` from the `basic`
list, and `:18-19` describe pre-1.11 `standard`/`full` memberships — the real
sizes are 6 / 12 / 17 (`src/config/tools.ts`). Both are consumers the future
site table must either manage or explicitly declare out of scope. **The
`.env.example` staleness is deliberately not fixed here** — it is a docs rewrite
with no bearing on the derivation, and it is filed for a standalone fix or #88's
site half.

**Verify:** set `Run all N tests` in `README.md` **and** the `N tests, 100% pass
rate` line in `docs/README.md` to deliberately wrong numbers, then run
`./scripts/check-doc-versions.sh` — it still reports all checks passed.

**Disproven 2026-09-11 (issue-88 site half, T6 E1).** Both sites are now rows in the shared table,
so the checker names both by `file:line` and exits 1. Run quoted under the tool-count twin below.

**Verify, tool-count twin:** set the README `all 17 tools` table cell (`:227`)
to `99 tools` and run the checker — it still passes, because `head -1` reads
only README's *first* occurrence at `:9`. **Run 2026-09-09**
(issue-88-tool-count-source T8): with `:227` reading `| \`all\` | all 99 tools |`
and `:9` untouched, `env -u FORCE_COLOR ./scripts/check-doc-versions.sh` printed
`✅ README.md tool count: 17` and `✅ All documentation checks passed!` at
**exit 0**. The trap is live on the tool count exactly as it is on the test
count. Restore from a file copy, never `git checkout --`.
**Disproven 2026-09-11 (issue-88 site half, T6 E1).** The same three-site experiment this entry
prescribes — `README.md:227` set to `| \`all\` | all 99 tools |`, `README.md:390` and
`docs/README.md:78` set to `9,999` — now **fails**, naming every one of them:

```
❌ README.md:227 tool count: 99 (expected 17)
❌ README.md:390 test count: 9999 (expected 3350)
❌ docs/README.md:78 test count: 9999 (expected 3350)
📊 Doc count sites: 21 rows — 18 ok, 3 failed, 0 skipped
❌ Found 3 documentation inconsistencies          [exit 1]
```

Do not use either Verify line to test this entry; they are kept as the record of what the trap was.

**Verify line re-run 2026-08-28** (openmeteo-nullable-series-types curation, on a
tree whose count had just moved 2,809 → 2,814): both sites set to `9,999`, and
the script still printed `✅ README.md test count: 2814`, `✅ CLAUDE.md test
count: 2814` and `✅ All documentation checks passed!`. The trap is intact and
unchanged. (The same
experiment on the **badge** now correctly fails; do not use the badge to test this
entry.)

**Evidence — this trap has already fired in production, on the front page.**
`README.md`'s default-preset sentence was authored `6 tools` correctly at
`1e960b9` (v1.11.0) and silently rewritten to `17 tools` by
`db84d03 chore: Release v1.14.0`, an automated release commit, because the
writer's README substitution is global and cannot tell a preset count from a
total. The `basic` preset holds six; the sentence's own list names six. It
stated a falsehood on the project's front page for **every release from v1.14.0
to v1.29.0**, and no check ever caught it, because the checker's `head -1` reads
only README's first occurrence (`:9`) and never reached `:91`. Corrected
2026-09-09 by rewording the sentence to name the `basic` preset instead of a
number, which puts the site permanently out of the writer's reach. Re-derive
with `git log -L '/\*\*Default preset:\*\*/,+1:README.md'`. This is the
strongest evidence this entry carries, because it is the entry's own
hypothetical actually happening.

**Evidence:** first recorded 2026-08-24 (`338c2b0`) as "the badge is never
validated". Re-running that Verify line on 2026-08-24 during the
changelog-link-refs run **falsified the badge half**: `tests-9%2C999%20passing`
extracts `9999` and reports `❌`, because `31ce822` (2026-07-07) had already
added the encoded-badge check this entry's own Status line had proposed as its
lint candidate — the entry was written against a stale reading of the script.
The `head -1` gap at `README.md:390` is real and survives, confirmed by the same
deliberate-wrong-value experiment: `9,999` there still reports `✅`.

**Broadened 2026-08-25** (`99ba469`, lightning-safe-message-coherence): a
**fifth** site, `docs/README.md`'s **Test Coverage** line, was found by the
Antigravity plan review (R2) — a site this entry had never listed, and one the
checker never reads. The review's stated consequence ("the acceptance gate will
fail") was wrong, which is the point: it fails *silently*. Verify line re-run the
same day with **both** unvalidated sites set to `9,999`, and
`./scripts/check-doc-versions.sh` still reported `✅ All documentation checks
passed!`.

**A plan can also get this wrong one level up, 2026-08-29** (`17b2699`, issue-86
territory NWPS coverage T4): the implementation plan reasoned that *"no
version/tool/test-count string changes"* occurred because *"the test-count anchors
are rewritten only by `/release`"*, and so tasked no doc update at all — while its
own T4 acceptance required `check-doc-versions.sh` to pass. The test task then
added seven tests (2,815 → 2,822) and left the checker **red on the branch**. The
anchors are not `/release`'s alone: the immediately preceding commit on `main`,
`90041f1` (a `test:` commit), moved the README badge 2,814 → 2,815 by hand. **The
commit that moves the count moves the five sites with it**; `/release` rewrites
them again, but it is not the first or only writer. A plan that adds or removes a
test must task the doc update, and a plan asserting the count does not move should
be tested against the suite rather than believed.

**Status:** **retired 2026-09-11** (issue-88 site half — see the Retired paragraph above; the entry is kept whole as the record of the trap). Formerly active, **widened 2026-09-09 (issue-88 source half)** — the entry now covers the tool count as well as the test count; the lint candidate below is half-closed, since the *derivation* half is now a single module with a red test behind it while the *site* half is untouched. **narrowed** 2026-08-24, **broadened and re-verified
2026-08-25**, **Verify line re-run 2026-09-08** (`f4115f2`, forecast-auto-source-contract T7 — the count moved 3,292 -> 3,304 and all five sites were edited by content; with both unvalidated sites then set to `9,999` against the real `3,304`, `env -u FORCE_COLOR ./scripts/check-doc-versions.sh` still printed `✅ README.md test count: 3304`, `✅ CLAUDE.md test count: 3304`, `✅ README.md tests badge: 3304` and `✅ All documentation checks passed!` at exit 0, never once naming `docs/README.md` — the trap is intact and both gaps are still exactly the two this entry names), **Verify line re-run 2026-09-03, second time** (`4cac538`, critical-alert-banner diff-triage MAJOR-5 — the count moved 3,132 → 3,250 and all five sites were edited by content; with both unvalidated sites then set to `9,999` against the real `3,250`, `env -u FORCE_COLOR ./scripts/check-doc-versions.sh` still printed `✅ README.md test count: 3250`, `✅ CLAUDE.md test count: 3250`, `✅ README.md tests badge: 3250` and `✅ All documentation checks passed!` at exit 0, never once naming `docs/README.md` — the trap is intact and both gaps are still exactly the two this entry names), **Verify line re-run 2026-09-03** (`99cc032`, jma-service-residuals T4 — the count moved 3,130 → 3,132 and all five sites were edited by content; with both unvalidated sites then set to `9,999` against the real `3,132`, `env -u FORCE_COLOR ./scripts/check-doc-versions.sh` still printed `✅ README.md test count: 3132`, `✅ CLAUDE.md test count: 3132`, `✅ README.md tests badge: 3132` and `✅ All documentation checks passed!` at exit 0, never once naming `docs/README.md` — the trap is intact and both gaps are still exactly the two this entry names), **extended 2026-08-29**, **Verify line re-run 2026-09-02** (`d65ef25`, noaa-forecast-horizon-disclosure T2 — the count moved 2,933 → 2,941 and all five sites were edited by content; with both unvalidated sites then set to `9,999` against the real `2,941`, `env -u FORCE_COLOR ./scripts/check-doc-versions.sh` still printed `✅ All documentation checks passed!` — the trap is intact and both gaps are still exactly the two this entry names), **Verify line re-run 2026-09-01, second time** (`f48eda3`, openmeteo-nullable-scalar-types T6 — the count moved 2,917 → 2,933 and all five sites were edited by content; with both unvalidated sites then set to `9,999` against the real `2,933`, `env -u FORCE_COLOR ./scripts/check-doc-versions.sh` still printed `✅ README.md test count: 2933`, `✅ CLAUDE.md test count: 2933`, `✅ README.md tests badge: 2933` and `✅ All documentation checks passed!` — the trap is intact and both gaps are still exactly the two this entry names), **Verify line re-run 2026-09-01** (`18489ed`, marine-sea-state-taxonomy T4 — the count moved 2,900 → 2,917 and all five sites were edited by content; with both unvalidated sites then set to `9,999` against the real `2,917`, `env -u FORCE_COLOR ./scripts/check-doc-versions.sh` still printed `✅ README.md test count: 2917`, `✅ CLAUDE.md test count: 2917`, `✅ README.md tests badge: 2917` and `✅ All documentation checks passed!` — the trap is intact and both gaps are still exactly the two this entry names), **Verify line re-run 2026-08-27** (`7a1e65d`, wildfire
band-rounding T2 — the count moved 2,611 → 2,660 and all five sites were edited
by content; with both unvalidated sites then set to `9,999` against the real
`2,660`, `./scripts/check-doc-versions.sh` still printed `✅ README.md test
count`, `✅ CLAUDE.md test count`, `✅ README.md tests badge` and `✅ All
documentation checks passed!`, never once naming the two it does not read — the
trap is intact and both gaps are still exactly the two this entry names), **and
2026-08-26** (`07661a9`,
issue-78-log-level-numeric T2 — both unvalidated sites set to `9,999` with the
real count at `2,606`, and `./scripts/check-doc-versions.sh` still reported
`✅ All documentation checks passed!`; the trap is intact and unchanged, and
both gaps are still exactly the two this entry names). **Verify line re-run again 2026-08-27** (`a734bf0`/`ffe8e6b`, issue-82
display-band-coherence T5 and T6 — the count moved 2,700 → 2,717 → 2,742 and all
five sites were edited by content each time; with both unvalidated sites then set
to `9,999` against the real `2,742`, `env -u FORCE_COLOR
./scripts/check-doc-versions.sh` still printed `✅ README.md test count`,
`✅ CLAUDE.md test count` and `✅ All documentation checks passed!`, never once
naming the two it does not read — the trap is intact and both gaps are still
exactly the two this entry names). **Verify line re-run again 2026-08-28** (`b4d8722`, issue-83 absent-strike-distance T2 — the count moved 2,759 → 2,772 and all five sites were edited by content; with both unvalidated sites then set to `9,999` against the real `2,772`, `env -u FORCE_COLOR ./scripts/check-doc-versions.sh` still printed `✅ README.md test count`, `✅ CLAUDE.md test count` and `✅ All documentation checks passed!`, never once naming the two it does not read — the trap is intact and both gaps are still exactly the two this entry names). **Verify line re-run again 2026-08-29** (`17b2699`, issue-86 territory NWPS coverage T4 — the count moved 2,815 → 2,822 and all five sites were edited by content; with both unvalidated sites then set to `9,999` against the real `2,822`, `env -u FORCE_COLOR ./scripts/check-doc-versions.sh` still printed `✅ README.md test count: 2822`, `✅ CLAUDE.md test count: 2822`, `✅ README.md tests badge: 2822` and `✅ All documentation checks passed!`, never once naming the two it does not read — the trap is intact and both gaps are still exactly the two this entry names). Match every site by
content, never by line number — the `npm test`
comment has moved three times (346 → 381 → 390), and this entry's own citation
of it was stale by 44 lines until 2026-09-09. Lint candidate — anchoring a check on
`Run all [0-9,]+ tests` and one on `docs/README.md`'s count would close both gaps
mechanically and let this entry retire. Standing lesson beyond the specific gaps:
an entry asserting that a checker *misses* something has a shelf life, so run its
Verify line before relying on it — and an entry enumerating sites can be
**incomplete** as easily as stale, so re-derive the list from
`update-docs-for-release.sh` rather than trusting the entry's own count.

---

## G55 — The publish workflow reports failure after a successful publish, because its verification window is shorter than npm's own processing delay

**Retired:** 2026-08-30, fixed by `79ea177` (T1, [weather-mcp#90](https://github.com/weather-mcp/weather-mcp/issues/90)).
Two reasons. First, this entry duplicates [G39] — same trigger, same publish run,
a different remedy (widen the loop vs. read `curl` instead of `npm view`) — and
that duplication is itself how the `min-release-age` claim below survived
unchallenged: two entries citing each other's shape read as corroboration, not as
one trap described twice. Second, the `min-release-age` attribution in the Rule
below is disproven — marked in place, see below.

**Trigger:** reading the result of `publish.yml` after pushing a `vX.Y.Z` tag, or
deciding what to do about a red release run.

**Rule:** a red `publish.yml` is **not** evidence that nothing published. Read the
**`Publish to npm` step** before reacting: if it ends `+ @dangahagan/weather-mcp@X.Y.Z`,
the package is published and the tag is real. Confirm against the registry directly
with `curl -s https://registry.npmjs.org/@dangahagan%2Fweather-mcp`, **not**
`npm view` — this machine's npm config sets `min-release-age`, which returns a
plain `E404` for a version published minutes ago and looks identical to "never
published" ([G51]-family: a filtered read that reports as an absence).
**Disproven 2026-08-30:** tested directly at 05:50Z — with `min-release-age = 7`
live in the user's npm 12.0.2 config, `npm view @dangahagan/weather-mcp@1.25.13
version` returned `1.25.13` for a version published 26 minutes earlier, identical
to the result under `--min-release-age=0`. `min-release-age` gates **install and
pack resolution, not `view`**; the `E404` this rule attributed to it is far
better explained by the propagation lag documented three paragraphs above (and
in [G39]). The **[G51] citation above does not describe anything real here** —
drop it; it does not apply to this case. Never re-run the workflow and never
`npm publish` by hand on the strength of the red alone; a second publish of the
same version fails, and a second publish of a *bumped* version ships a release
nobody asked for.

**npm 12 consequence:** because the `E404` was propagation lag and not
`min-release-age`, this also settles what `publish.yml:29-30` defers — it pins
npm 11 with a comment promising to revisit for v12. Adopting npm 12 in CI would
**not** break the verify step. It also removes the argument this entry made for
switching the automated probe from `npm view` to `curl` in the first place — that
argument no longer holds either.

**Why:** the `Verify publication` step polls `npm view` 10 times at 15 s, so it
gives up after **150 s**, and npm answers the publish itself with *"Your package
is being processed and may take a few minutes to become available."* The two
numbers are simply not related, so the step is a race the registry is under no
obligation to win. It has now lost twice in a row.

**Verify:** `gh run view <id> --log | grep -a "Publish to npm" | tail -5` shows
the `+ @dangahagan/weather-mcp@X.Y.Z` line and the Sigstore provenance entry on a
run whose overall conclusion is `failure`.

**Evidence:** v1.25.11 (run 33235201174, 2026-08-29) and v1.25.12 (run
33270536961, same day) both concluded `failure` with **only** `Verify publication`
red; both packages published normally and both became `latest`. v1.25.12 is the
sharp case — the publish step logged `+ @dangahagan/weather-mcp@1.25.12` at
19:20:19Z, the verify step exhausted its ten attempts at 19:22:57Z, and the
registry's own `time` field records the version as available at **19:22:57.235Z**.
It missed by under a second. **Corrected 2026-08-30:** the give-up time here is
unanchored and about five seconds late. The step's own duration was measured at
153 s against a publish step ending 19:20:19Z, putting exhaustion at
**19:22:52Z** and the miss at **five seconds**, which is the figure [G39] now
carries. The point the entry was making is unchanged and if anything sharper.

**Status:** retired — superseded by [G39], which now carries this trap's live
status. `79ea177` widened the loop to 40 attempts at 15 s and turned exhaustion
into a `::warning::` + exit 0 instead of `::error::` + exit 1, so the verification
no longer fails on a successful publish. Related: [G28] (a probe that fails
reports as a clean negative), [G4] (never trust the status alone — here the
status is red and the outcome is success), [G47] (a control that proves the
measurement happened at all).
