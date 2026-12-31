# Contributing to Weather MCP Server

Thank you for your interest in contributing to Weather MCP Server! This document provides guidelines and instructions for contributing.

## Code of Conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md). By taking part, you agree to keep to it.

## How to Contribute

### Reporting Bugs

If you find a bug, please open an issue on GitHub with:
- A clear, descriptive title
- Steps to reproduce the issue
- Expected vs. actual behavior
- Your environment (OS, Node.js version, etc.)
- Any relevant error messages or logs

### Suggesting Enhancements

We welcome feature suggestions! Please open an issue with:
- A clear description of the feature
- The use case it addresses
- Any implementation ideas (optional)

### Pull Requests

1. **Fork the repository** and create your branch from `main`
2. **Make your changes** following the coding standards below
3. **Test your changes** thoroughly
4. **Update documentation** if needed
5. **Submit a pull request** with a clear description

## Development Setup

1. Clone your fork:
```bash
git clone https://github.com/your-username/weather-mcp.git
cd weather-mcp
```

2. Install dependencies:
```bash
npm install
```

3. Build the project:
```bash
npm run build
```

4. Run tests:
```bash
npm test
```

## Coding Standards

### TypeScript

- Use TypeScript for all code
- Enable strict mode (already configured)
- Provide type annotations for function parameters and return values
- Avoid using `any` type unless absolutely necessary

### Code Style

- Use 2 spaces for indentation
- Use single quotes for strings
- Add semicolons at the end of statements
- Follow existing code patterns and conventions
- Keep functions focused and single-purpose
- Use descriptive variable and function names

### Comments

- Add comments for complex logic
- Document public APIs and interfaces
- Explain "why" not "what" in comments
- Keep comments up-to-date with code changes

### Error Handling

- Always handle errors gracefully
- Provide clear, user-friendly error messages
- Log detailed errors for debugging (to stderr)
- Never expose internal errors to end users

## Project Structure

```
weather-mcp/
├── src/
│   ├── index.ts           # Stdio entry point
│   ├── http.ts            # Streamable HTTP entry point (weather-mcp-http, behind OAuth)
│   ├── server/weatherServer.ts  # Tool registration, dispatch, services
│   ├── services/
│   │   ├── noaa.ts        # NOAA API service
│   │   └── openmeteo.ts   # Open-Meteo historical weather API service
│   ├── types/
│   │   ├── noaa.ts        # NOAA TypeScript type definitions
│   │   └── openmeteo.ts   # Open-Meteo TypeScript type definitions
│   └── utils/
│       └── units.ts       # Unit conversion utilities
├── tests/                 # Test files
│   ├── unit/              # Fast, offline; HTTP mocked (npm test)
│   ├── integration/       # Offline, loopback only (npm test)
│   └── live/              # Real upstreams, run by hand (npm run test:live)
├── docs/                  # User-facing documentation
│   ├── TOOLS.md           # Per-tool reference
│   ├── TOOL_CONTRACTS.md  # Per tool: what a change must keep
│   ├── REQUESTS_AND_CACHING.md # Rules for requests, budgets and the cache
│   ├── CLIENT_SETUP.md    # Setup for 8 MCP clients
│   ├── CONFIGURATION.md   # Every setting and optional key
│   ├── FEATURES.md        # What each feature does
│   ├── COVERAGE.md        # Limits of the data, by topic and country
│   ├── DATA_SOURCES.md    # Every source, with licence and credit
│   └── testing/           # TESTING_GUIDE.md, TEST_SUITE_README.md
└── dist/                  # Compiled output (generated)
```

## Testing

### Before Submitting

1. Run the build to check for TypeScript errors:
```bash
npm run build
```

2. Run the linter (ESLint, 0 problems expected), then the typechecker over `src/`, `scripts/` and `tests/`:
```bash
npm run lint
npm run typecheck
```

3. Run the test suite (unit and integration, offline):
```bash
npm test
```

   To check against the real upstream APIs, run `npm run test:live`. It is slower and some
   tests can flake.

4. Test manually with Claude Code (if possible)

### Adding Tests

When adding new features:
- Add tests under `tests/unit/` for new service methods. They run offline; mock HTTP the way the
  existing tests in that directory do
- Update `docs/testing/TESTING_GUIDE.md` with new manual test scenarios
- Ensure all existing tests still pass

### Defining a Weather Product

`src/sources/products.ts` holds one reviewed definition for each weather product. It covers ten
products so far. The server does not read the definitions, so adding one changes no answer.

To add a product:

1. Add its ID to `SOURCE_PRODUCT_IDS` in `src/sources/schema.ts`, and to the list in
   `tests/unit/source-registry.test.ts`. An ID is never reused. A renamed product keeps its former ID
   in `aliases`.
2. Add what it needs in `src/sources/references.ts`: a producer, an adapter (the service class and
   method), and a coverage predicate if the code has one. Set the adapter's `family`, the last
   argument of `adapter(...)`, only when the service reads through that family's shared code:
   `garnish-json` when it reads through `src/utils/garnishJsonReader.ts`. A national warning feed
   uses the existing `national-cap` adapter, which already has its family, and names its feed code.
   Leave `family` unset for any other service. The two families are described below.
3. Write the definition in `src/sources/products.ts`. Import each limit from the module that uses it,
   and do not copy the number. Read the licence page, and put the day you read it in
   `rights.reviewedOn`.
4. Update `UNMAPPED_SERVICES` in the same file. Remove the service file if its products are now all
   defined. Set it to `partial` if some are not.
5. Set `probe` to the check that fits the product. If none fits, add its ID to `PROBE_IDS` in
   `src/sources/schema.ts`, describe it in `references.ts`, and write it in
   `scripts/sources/probe/probes.ts`, with its test cases in
   `tests/integration/source-probe-families.test.ts`.
6. Run both commands. They need no network and no build:

```bash
npm run sources:validate
npm run sources:coverage
```

For JSON, use `npm run --silent sources:coverage -- --format json`.

`npm run --silent sources:routes` lists, offline, which approved products a fixed set of points
would select, with and without a known country. It makes no request. The server does not use the
result, and the report does not say that a source covers a point.

`coverage.area` and `coverage.predicate` of the ECCC SWOB and NEA products are checked against
their sections by `tests/unit/source-routing-parity.test.ts`. A new supplement with its own section
adds its rows there. Nothing enforces the new rows.

To start a definition, run `sources:add` with a JSON file that describes the candidate. It needs no
network. It previews by default: it prints the file names and what needs review, and writes nothing.
Add `--write` to write the review files to `.claude/scratch/source-candidates/<productId>/`, or give
another folder with `--out`. A rerun replaces the files it wrote. It refuses a file you edited by
hand, and it names that file. It refuses a host that is in no reviewed list. The command never
activates a source: it changes nothing under `src/`. The steps above stay the way to activate one.

```bash
npm run --silent sources:add -- candidate.json
npm run --silent sources:add -- candidate.json --write
```

An input holds these fields. `feedCode` is for `national-cap` only. `radiusKm` is the distance the
product answers within.

```json
{
  "productId": "eccc-example",
  "producerId": "eccc",
  "family": "garnish-json",
  "title": "ECCC example observations",
  "cadence": "Hourly",
  "hosts": ["api.weather.gc.ca"],
  "capability": "observations",
  "tool": "get_current_conditions",
  "kind": "observed",
  "coverage": { "area": ["CA"], "radiusKm": 25 },
  "rights": {
    "basis": "licence",
    "evidenceUrl": "https://eccc-msc.github.io/open-data/en/licence/",
    "attribution": "Data Source: Environment and Climate Change Canada.",
    "reviewedOn": "2026-12-15"
  }
}
```

The exit code is 0 for a preview or a write, 2 for a bad input or a refused candidate, and 3 for a
target the command will not write to.

The checks find a service file that nobody listed. They cannot find a second product that uses a
service and host already defined, so look for one when you change a service.

`sources:validate` refuses a family that is not `garnish-json` or `national-cap`.
`sources:coverage` lists the approved products of each family. The server does not read the
family.

#### The `garnish-json` family

`src/utils/garnishJsonReader.ts` is the shared reader for keyless JSON garnish sources. ECCC SWOB
(`src/services/ecccSwob.ts`), PEGELONLINE (`src/services/pegelonline.ts`), the ECCC city forecast
(`src/services/ecccCityForecast.ts`) and the NWS smoke forecast (`src/services/smokeForecast.ts`) read
through it.

The reader holds the order that the rules depend on. It builds one bounded client: no redirect is
followed, the byte limit applies, and the deadline adapter owns the timer. It maps a request
failure to the service's fixed texts. It parses the body before it writes the cache, so a failure
is never cached, and an empty list is. It logs each failure once with
`{ service, operation, status, code }` only, and marks the error as logged. Concurrent calls for
one key make one request.

The reader takes an optional circuit breaker (`src/utils/circuitBreaker.ts`), which stops the requests
for a while after repeated failures. ECCC SWOB passes one. A service that passes none sends a request
for every answer that is not cached.

The service keeps what belongs to the product: the base URL, the path, the request parameters, the
point rounding, the cache and its key, the TTL entry in `src/config/cache.ts`, the timeout, the
fixed messages and its public method. It also keeps its measured `<SERVICE>_MAX_RESPONSE_BYTES`
limit and passes it to the reader. The parser is a pure function in `src/utils/` that throws on a
body it cannot use.

**Configuration only.** A new keyless source that answers one GET with a JSON body, which its own
parser reads. The parsed value is cached whole under one key. The source is garnish: on a failure
its section omits itself, and nothing claims coverage.

**Needs a design.**

- An API key.
- A request spacer or a retry.
- More than one request for one answer.
- An answer that must not be cached. EFFIS does not cache its `absent` answer.
- A log field beyond the four. NEA Singapore logs `product`.
- A failure that must fail the tool call (a contract source), or any alert or coverage claim.

**Tests.** A new source needs its own service test, as `tests/unit/eccc-swob-service.test.ts`
does. It also needs a row in `SITES` in `tests/unit/shared-pull-sites-feeds.test.ts`. The
answer for a spent tool budget runs only inside a budget, so the ordinary service tests never
reach it.

#### The `national-cap` family

`NATIONAL_CAP_FEEDS` in `src/services/nationalCap.ts` holds one entry per national warning feed.
One service reads all of them, and `get_alerts` finds a feed by its country code. An entry is data
of type `NationalCapFeed` (`src/types/cap.ts`).

**Every change to an alert feed gets the full safety review, also when only data changes.** A
wrong setting can turn a failed or misread list into "no active alerts". That is a false all-clear
on safety data.

**Configuration only.** A new feed whose index is RSS or Atom (`indexKind`), whose documents are
CAP 1.2, and whose behaviour fits the existing settings:

- `name`, `indexUrl`, `indexKind`, `preferLanguage`, `attribution`, `publisher`;
- `allowedHosts` and `allowedPathPrefixes` (required: no feed is fetched without them);
- `polygonSource`: `'inline'`, `'linked-parameter'` or `'none'`. Before you choose `'inline'`, test
  the drawn areas against the towns that the warnings name (`GOTCHAS.md` G256). If named towns fall
  outside, choose `'none'`, and every warning is listed for the whole country;
- `requestsPerMinute`, `indexMaxAgeDays`, `maxPointsPerRing`, `maxDocumentBytes`,
  `documentFetchConcurrency`;
- `strictIndexShape`, `quietIndexLinkHosts`, `checkQuietLinkPath`;
- `htmlIndexFallback`, `upgradeHttpLinks`, `linkHostAliases`, `omitSenderName`.

**Needs a design.**

- A new index format. SACHET's HTML index needed one.
- A new source of geometry.
- A host that other publishers share. `checkQuietLinkPath` exists for this case, but the design
  must show that the path names the publisher (`GOTCHAS.md` G255).
- Any change to when an empty list is believed.
- A change to the service, the parser or the lifecycle filter. Such a change reaches every feed.

#### Checking the live sources

`npm run sources:check` asks each approved product's real source one small question, through the same
code that the server uses. It needs the network. A full run normally makes 13 requests and takes about 17
seconds. For NVE it asks for the list of avalanche regions and the list of landslide warnings only, so `healthy`
there says nothing about the daily levels or the text of a warning. A request that is repeated because the
source had closed the connection is counted too.

```bash
npm run sources:check                                   # every approved product
npm run sources:check -- --product eccc-swob            # one product
npm run --silent sources:check -- --format json
```

| Outcome | Meaning |
|---|---|
| `healthy` | The server's own code got a value that it would show, or a valid empty warning list. |
| `degraded` | Part of the answer was usable and part was not. |
| `failed` | The source answered with something that the server cannot use, or did not answer while another source did. |
| `rate-limited` | The source said that it had too many requests. Wait for the time that the report gives, or for a few minutes if it gives none. |
| `unverified` | The check could not tell. No source answered, or the run stopped asking that host or reached its time limit. |

The exit code is 0 when every product is healthy and 1 when one is not. It is 2 when the command
refuses to run, for example for an unknown product.

- **One product alone cannot tell a fault in the source from a fault in your network.** If it gets no
  answer, the result is `unverified`. Run the full check to compare it with the others.
- **A warning feed is checked by its list only.** No warning is opened, so `healthy` does not mean that
  each warning can be read.
- The report holds no message, address or place from a source, so you can paste it in an issue.

The tests run the command with the network blocked. No test and no CI job asks a real source with it, except the scheduled workflow described below.

#### Keeping a history of the checks

`npm run sources:history` keeps the reports of `sources:check` in one JSON file, and works out from them what has been
down and for how long. It needs no network.

```bash
npm run --silent sources:check -- --format json > check.json    # exits 1 when a source is not healthy
npm run --silent sources:history -- init --store history.json
npm run --silent sources:history -- record --store history.json --report check.json --runner local
npm run --silent sources:history -- report --store history.json                  # Markdown
npm run --silent sources:history -- report --store history.json --format json
```

`sources:check` still writes its report when it exits 1, so record it either way.

- **An incident opens** after 3 problem checks in a row that span at least 24 hours. A warning feed, and an answer in a form
  the server cannot read, need only 2 checks that span at least 1 hour.
- **An incident ends** after 2 healthy checks in a row. A rate limit or an unverified result changes nothing.
- **Every change is only proposed.** Nothing opens an issue, holds a product or changes a route.
- **Widespread:** when more than half of at least 3 hosts have a problem in one run, the history marks it once and does not
  count those checks for any product. Look at your network or the runner first.
- **Runner fault:** a run where every result is unverified. It changes nothing.
- A new version of a probe starts a new series. An open incident in the old one ends as superseded, not as recovered.

The exit code is 0 when the command did its work, also with an open incident. It is 2 for a bad argument or a bad report,
and 3 when the history file is missing, damaged or locked. `record` never makes a missing file: use `init`, or `restore`.

The file is the whole history, so a copy is a backup. `restore --store FILE --from COPY` checks the copy and puts it back. It
refuses to replace a newer history, or a damaged one, unless you add `--replace`. If a command stops with a lock, check that
no other command runs, then delete `FILE.lock`.

#### Previewing incident reports

`npm run sources:incidents` shows the issue that each incident in a history would get. It also checks one incident again. It never
contacts GitHub or any other issue tracker, and it never changes the history.

```bash
npm run --silent sources:incidents -- preview --store history.json
npm run --silent sources:incidents -- preview --store history.json --second check.json --network separate
npm run --silent sources:incidents -- preview --store history.json --practice practice.json
npm run --silent sources:incidents -- replay --store history.json --incident pegelonline@2026-12-15T07:39:05.225Z
```

**`preview`** needs no network. It prints each issue to open, update, close or reopen, with its whole text. `--second` is a report of
`sources:check --format json` from another place. `--network` is your own statement on the two networks: `separate`, `shared` or
`unknown` (the default). The issue gives one word for the two checks together:

- **corroborated:** the second check found the same kind of problem.
- **different:** it found another kind of problem.
- **mixed:** it found the source healthy.
- **unverified:** there is no second check, it gave no evidence, or the two cannot be compared. They can be compared when they
  used the same commit and the same version of the check, no more than 12 hours apart.

No word opens or ends an incident. Only the checks in the history do that.

**A practice file** stands in for an issue tracker. With `--practice`, `preview` compares the history with the issues in the file and
applies its changes there, so a second run prints `Nothing to change.` To start one, put this line in it:

```json
{"format":"weather-source-practice-issues","fileVersion":1,"issues":[]}
```

To act as a person who closes an issue, change its `state` to `closed` and leave `ended` as `null`. The issue then stays closed until
another incident follows this one. A line that starts with `Look at issue` means that the history no longer holds the incident.
That is not a recovery, so nothing is closed.

**`replay`** makes the same small check of the source again, once, and prints the word. It writes nothing. Use a clean checkout of the
commit that the issue names. `replay` compares only the commit, so it cannot see a change that you did not commit. It refuses, and
asks nothing, when:

- the incident is not open;
- the checkout is on another commit;
- the last failure is more than 12 hours old;
- the source's host limited its requests in the last 6 hours, with no newer answer since.

`replay` asks one source only. When that source does not answer at all, it cannot tell the source from your own network, so it says
`unverified`. Then run the full `npm run --silent sources:check -- --format json` on the same commit and give the report to
`preview --second`. Do the same for a commit that is older than this command, because `replay` does not exist there.

The exit code is 0 when the command did its work, whatever the word. It is 2 for a bad argument, a bad second report or a refusal, and
3 when the history or the practice file is missing, damaged or locked.

#### Scheduled checks

The workflow `.github/workflows/source-health.yml` checks the sources on GitHub Actions. It is scheduled four times an hour,
on `main` only, in `weather-mcp/weather-mcp` only. GitHub delays and drops many scheduled runs, so far fewer start. Each run builds on the newest history, checks the products that are due, records the
report, and uploads the new history. It publishes nothing, and no pull request or push starts it.

- **A product is due** when it has no history, or its last check is at least 5 h 30 min old. The interval is 6 hours. A product
  whose last result was a rate limit or `unverified` is checked again after that interval, like any other. A runner fault (every
  result `unverified`) is the exception: it records nothing for any product, so they stay due and the next run checks them
  again. A run with nothing due checks no source and uploads nothing.
- **The history** is the artifact `source-health-history`. It is public, because the repository is public. It is kept 90 days. Each
  upload holds the whole history, so the newest one is enough.
- **The run summary** says what was checked and lists the windows in the last 14 days in which a product was not checked, then the
  history report.
- **Nothing is escalated yet.** A run opens no issue and sends no message. Read the summary.

How to read a run:

- **Green** means the run completed. It does not mean the sources are well. Read the report in the summary. Read the diagnosis and
  the incident class before you name a cause. "Runner fault" says nothing about the sources. "Fault in the check itself" points to
  the probe.
- **Red** means the run failed in the runner or in the history. The last line of the log names the step. It says nothing about the
  sources. Fix the cause, or dispatch the run again.

The workflow has three inputs. Dispatch it from `main`:

```bash
# Check these products now, due or not. Separate IDs with commas or spaces.
gh workflow run source-health.yml -f products="eccc-swob,open-meteo-forecast"

# Roll back: build on the history of that run, not on the newest one.
gh workflow run source-health.yml -f base-run=1234567890

# Start a new history. The earlier history is not carried over.
gh workflow run source-health.yml -f start-fresh=true
```

- **`products`** also works when nothing else is due. Without it, a manual run checks only what is due.
- **`base-run`** takes a run number. The run builds on that run's history and always uploads, also when nothing is due, so the next
  run builds on it. It refuses a run that is unknown, expired, from a fork, or from another workflow. List the runs with
  `gh run list --workflow source-health.yml`.
- **`start-fresh`** needs no earlier history and asks for none.
- A re-run of a run that used `base-run` or `start-fresh` is refused. Dispatch again, after you read the latest history.
  A re-run of a plain run whose run ID is already in the history records nothing new, uploads nothing, and says so in its summary.
- GitHub keeps one waiting run per group. A manual run that waits behind another can be cancelled when a later scheduled run
  arrives. Look at the run list, and dispatch again if yours is gone.

When something is wrong:

- **Pause:** `gh workflow disable source-health.yml`. **Resume:** `gh workflow enable source-health.yml`. After a long pause, read
  the "not checked" windows in the next summary.
- **Roll back** a bad history with `base-run`, as above. The next runs build on the new upload.
- **History lost:** when every earlier history has expired, or none was kept, the run stops and says so. Dispatch with
  `start-fresh=true`.
- **60-day disable:** GitHub turns off a scheduled workflow in a public repository after 60 days with no repository activity.
  The workflow then shows as disabled in the Actions tab. Run `gh workflow enable source-health.yml`, or press Enable there. Then
  dispatch it once.

## Documentation

### When to Update Documentation

Update documentation when you:
- Add a new tool or feature
- Change existing functionality
- Fix a bug that affects usage
- Improve performance significantly

### Which Files to Update

- `README.md` - Short summaries only: a new tool, a changed install step or a source whose licence asks for a credit. Keep it under 60,000 bytes, because npmjs.com cuts a longer one
- `docs/FEATURES.md` - What a feature does, in detail
- `docs/COVERAGE.md` - Limits of the data, by topic and country
- `docs/DATA_SOURCES.md` - A new or changed data source, with its licence and credit
- `docs/CONFIGURATION.md` - Settings, optional keys and the size of each tool preset
- `docs/TOOLS.md` - For any change to a tool's parameters or output
- `docs/testing/TESTING_GUIDE.md` - For new test scenarios
- `CHANGELOG.md` - Add an entry under `[Unreleased]`
- Code comments - For implementation details

## Commit Messages

Write clear, descriptive commit messages:

### Format
```
Brief description (50 chars or less)

More detailed explanation if needed. Wrap at 72 characters.
- Bullet points for multiple changes
- Use present tense ("Add feature" not "Added feature")
- Reference issues and PRs where relevant
```

### Examples

Good:
```
Add support for hourly forecast

Implement new tool for hourly weather forecasts using NOAA's
hourly forecast endpoint. Includes error handling and tests.

Fixes #123
```

Bad:
```
fixed stuff
```

## Release Process

(For maintainers)

Most of this is scripted. `./scripts/update-docs-for-release.sh <patch|minor|major|X.Y.Z>`
does steps 1-2: it bumps `package.json` **and** `server.json` (which carries the version
twice), promotes the `[Unreleased]` section of the root `CHANGELOG.md` into a dated
`## [X.Y.Z]` section, writes that heading's `[X.Y.Z]:` compare-link definition, re-points
`[Unreleased]:` at the new tag, and updates the version, tool-count and test-count
references across the docs. Then `./scripts/check-doc-versions.sh` verifies the result.

1. Run `./scripts/update-docs-for-release.sh <bump> ["one-line summary"]`, then review the
   diff — especially the `CHANGELOG.md` wording, which is written for users of the server,
   not for someone reading the commits.
2. Commit: `git commit -m "chore: Release vX.Y.Z"`
3. Push `main`: `git push origin main`
4. Tag and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`
5. Create the GitHub release, with notes taken from the new `CHANGELOG.md` section. This starts `bundle.yml`, which attaches `weather-mcp.mcpb`; check it ([`PUBLISHING.md`](docs/publishing/PUBLISHING.md#32-the-claude-desktop-bundle))
6. Publish to the MCP registry: `./mcp-publisher login github && ./mcp-publisher publish`

**Do not run `npm publish` by hand.** Pushing the `vX.Y.Z` tag is what publishes the
package: it triggers `.github/workflows/publish.yml`, which re-checks that the tag and both
version fields agree, builds, tests, and publishes to npm with a provenance attestation via
trusted publishing (OIDC — there is no npm token to hold). A hand-published tarball would
carry no provenance and could silently disagree with the tag.

Note that `docs/releases/CHANGELOG.md` is a frozen historical copy ending at 1.6.0. The
canonical changelog is `CHANGELOG.md` at the repository root; add entries there, under
`[Unreleased]`.

## Questions?

If you have questions about contributing:
- Open an issue with the "question" label
- Check existing issues and discussions
- Review the code and documentation

## License

By contributing, you agree that your contributions will be licensed under the MIT License.

## Recognition

Contributors will be recognized in:
- GitHub contributors list
- Release notes for significant contributions
- Special thanks in README for major features

Thank you for contributing to Weather MCP Server!
