# Weather MCP Server - Test Suite Documentation

Quick reference guide for the Weather MCP test suite.

---

## Quick Stats

| Metric | Value |
|--------|-------|
| **Total Tests** | 31,590 |
| **Execution Time (`npm test`, offline)** | ~20 seconds |
| **Execution Time (live, `npm run test:live`)** | several minutes, network-bound |

The total counts every declared test, live ones included. It is collected without
running anything: `scripts/lib/collect-test-count.sh`.

---

## Running Tests

```bash
# The offline gate: unit + integration. CI and publish run this exact command.
npm test

# Only unit tests. They refuse every outbound connection (EUNITNET).
npx vitest run --project unit

# The live-network tests in tests/live/: real upstreams, run by hand, once per release.
# Serial, retry 1, 120 s timeout. Never run by npm test, CI or publish.
npm run test:live

# The same without the three cases that ask a rationed source
LIVE_SKIP_RATIONED=true npm run test:live

# One live file
npx vitest run --project live tests/live/usdm.test.ts

# Watch mode for development (unit + integration)
npm run test:watch

# Generate coverage report (unit + integration)
npm run test:coverage

# Run specific test file
npx vitest run tests/unit/cache.test.ts

# Count the declared tests without running any
scripts/lib/collect-test-count.sh
```

| Project | Directory | Setup files | Network | Server settings of the shell |
|---|---|---|---|---|
| `unit` | `tests/unit/` | `tests/setup/clean-env.ts`, `tests/setup/locale.ts`, `tests/setup/no-network.ts` | none (`EUNITNET`) | cleared |
| `integration` | `tests/integration/` | `tests/setup/clean-env.ts`, `tests/setup/locale.ts`, `tests/setup/loopback-only.ts` | loopback only (`ENONLOOPBACK` otherwise) | cleared |
| `live` | `tests/live/` | none | real upstreams | kept (its optional keys come from there) |

The `integration` guard is in-process. A child process a test spawns is not covered.

**The `live` project exists only when you ask for it.** `vitest.config.ts` adds it when the start is
`npm run test:live`, when a file argument names a path in `tests/live/`, or when `LIVE_SUITE=all` is
set, as `scripts/lib/collect-test-count.sh` does (`tests/helpers/liveProjectGate.ts`). So a bare
`npx vitest run` runs the offline tests only, and `--project live` with no such path stops before any
test. The value of an option is not a file argument: `--exclude tests/live/usdm.test.ts` does not ask
for the live tests.

**`npm run test:live -- $FILES` with an empty list still runs every live test,** and so does any other
argument that names no file, `--version` included. To run some files, use `npx vitest run --project
live` with their paths, which refuses an empty list.

**`LIVE_SKIP_RATIONED=true` leaves out the cases that ask a rationed source:** the two of Argentina's
SMN and the one of the lightning broker. They are reported as skipped, with the reason. Use it for the
second and later runs of a day. It is off by default, and any value other than `true`, `false`, `1` or
`0` fails these cases before a request. A release still needs one full run.

Offline tests give the same result in any shell. Before each test file,
`tests/setup/clean-env.ts` deletes `ENABLED_TOOLS` and every variable whose name starts with
`CACHE_`, `WEATHER_`, `API_TIMEOUT_`, `LOG_`, `ANALYTICS_`, `BLITZORTUNG_`, `NCEI_`, `FIRMS_`,
`GOOGLE_POLLEN_`, `GOOGLE_WEATHER_` or `DOTENV_`. A test that needs a setting sets it itself. When
the server starts to read a variable that this list does not cover, `tests/unit/clean-env.test.ts`
fails: add its prefix. No setup file may import from `src/`, because the config modules read the
environment when they load. The one exception is `tests/setup/locale.ts`, which imports
`src/config/locale.ts`: that module imports only Luxon and reads no setting.

Offline tests also give the same result in every language of the computer. `tests/setup/locale.ts`
sets Luxon to US English, as the server does; `live` does not load it.
`tests/integration/host-locale.test.ts` checks the server itself, in child processes in five languages.

---

## Test Organization

```
tests/
├── unit/
│   ├── Core Utilities       cache, validation, units, errors
│   ├── Weather Domain       airQuality, fireWeather, snow, marine
│   ├── Geospatial          distance, geohash, geography, timezone
│   ├── Security            security, security-v1.6
│   ├── Configuration       config, tool-config
│   ├── Handlers            imagery-handler, lightning-handler
│   ├── Services            ncei, rainviewer, retry-logic
│   └── Version-specific    v1.6.1-fixes, bounds-checking, alert-sorting
│
├── integration/             offline, loopback only
│   ├── error-recovery.test.ts
│   ├── http-app.test.ts, http-entry.test.ts, http-deadline-proxy.test.ts
│   ├── stdio-shutdown.test.ts
│   └── lightning-fixture-broker.test.ts   (in-process aedes MQTT broker)
│
├── live/                    real upstreams; npm run test:live only
│   ├── great-lakes-marine.test.ts
│   ├── safety-hazards.test.ts
│   ├── imagery.test.ts
│   ├── cpc-outlook.test.ts           (asks again after an unusable answer)
│   ├── marine-wave-maximum.test.ts   (a day's highest hour is its wave maximum)
│   └── lightning-broker-smoke.test.ts
│
└── helpers/                 shared test helpers (toolResult.ts: textOf for tool results)
```

---

## Test Coverage by Module

| Module | Coverage | Status | Notes |
|--------|----------|--------|-------|
| **Utils** | 100% | ✅ | All 15 utility files fully tested |
| **Errors** | 100% | ✅ | Complete error handling coverage |
| **Config** | 100% | ✅ | All configuration tested |
| **Handlers** | 25% | ⚠️ | Only 3/12 have direct unit tests |
| **Services** | 50% | ⚠️ | Only 3/6 have direct unit tests |
| **Analytics** | 0% | ❌ | New in v1.7.0, needs tests |

---

## Known Issues

### Flaky Live Tests

The files in `tests/live/` call real upstreams, so they can fail for reasons outside
this code: a slow or refusing API, or a broker that blocks your IP. `npm test` does not
run them, so they cannot fail the gate, CI or a publish. A human reads the result of
`npm run test:live` at release time.

Every live file now either classifies its errors (GOTCHAS G9) or has no catch at all.
A file that catches skips only on its service's own transport failure, matched exactly by
`tests/helpers/liveServiceTransport.ts` or `tests/helpers/liveAlertTransport.ts` (both locked
offline in `npm test`), or by its own fixed check (`spc-storm-reports`). Anything else,
assertion failures included, fails the file red, so a red result is worth reading before
re-running. `great-lakes-marine`, `safety-hazards` and `imagery` have no catch: any error fails
them.

A run that cannot verify its upstream is reported **skipped**, with the reason as its note, not
passed. Every skip goes through one helper, `skipUnverified` (`tests/helpers/liveSkip.ts`). The
live project retries a failed test once; when an earlier attempt failed, the helper rethrows that
attempt's error instead of skipping, so a real failure never reads as a skip. `imagery-composite`
skips with a note when the handler degrades to text-only because a tile fetch failed live with a
classified transport failure; any other text-only answer fails it. A skipped test proves only
its skip path; read the skip notes before calling an upstream healthy (G175).
`tests/unit/live-verdict-wiring.test.ts` pins this wiring offline in `npm test`: no live file
logs a skip, every file that imports a transport classifier calls `skipUnverified`, and no live
file calls `ctx.skip` directly.

`cpc-outlook` can be red because of a bad spell of NOAA's map server. The server then answers
HTTP 200 with an error body (`error 400 "Failed to execute query."`), and a broken query of ours
gets the same body. So the test asks a layer again, at most five times in one attempt, 3 seconds apart, and
prints a `NOTE` line when a good answer came late. A layer with no good answer is red, not skipped.
Vitest tries a red test once more, with five new asks; a pass then shows as `(retry x1)`, with no `NOTE`.
To tell the two causes apart, run the file again some minutes later: a bad spell passes, a broken
query stays red.

`marine-wave-maximum` has no retry, because a second fetch that agrees would hide the difference
that it looks for. If it is red, a day can print two different wave maxima: do not widen the test.

---

## Critical Test Files

These tests verify the most important functionality:

### Core Utilities (100% must pass)
- ✅ `tests/unit/cache.test.ts` - LRU cache with TTL
- ✅ `tests/unit/validation.test.ts` - Input validation
- ✅ `tests/unit/units.test.ts` - Unit conversions
- ✅ `tests/unit/errors.test.ts` - Error handling

### Security (100% must pass)
- ✅ `tests/unit/security.test.ts` - Input sanitization, bounds checking
- ✅ `tests/unit/security-v1.6.test.ts` - Privacy, injection prevention

### Weather Domain
- ✅ `tests/unit/airQuality.test.ts` - AQI calculations
- ✅ `tests/unit/fireWeather.test.ts` - Fire danger indices
- ✅ `tests/unit/snow.test.ts` - Snow analysis

---

## CI/CD Integration

### On Every Push and Pull Request (CI)
- `npm test`: the offline unit + integration gate (~20 seconds)
- No live test runs in CI
- The `image` job builds the container image on amd64 and arm64 and runs `scripts/smoke-image.sh` on it (not part of `npm test`)

### On Release
- `scripts/update-docs-for-release.sh` runs `npm test` once and refuses a red suite
- `npm run test:live` runs once, by hand, in full (without `LIVE_SKIP_RATIONED`); a human triages any failure
- `publish.yml`'s `build` job runs the same offline `npm test`; `publish-npm` publishes the file that `build` packed and runs no tests
- `publish.yml`'s `image` job smokes and pushes the container image, and `attest-image` signs it
- Security audit

---

## Troubleshooting

### Live Tests Timing Out?
```bash
# Increase the per-request timeout for slow networks
API_TIMEOUT_MS=60000 npm run test:live
```

### Live Tests Failing?
1. Check the upstream's status (for NOAA: https://weather.gov)
2. Read the failure: a transport failure is reported skipped with its reason as the note; anything red is a real result to triage
3. `npm test` is offline, so a red `npm test` is never a network problem

### Integration Test Fails With `ENONLOOPBACK`?
The test tried to reach a non-loopback host. Move it to `tests/live/`, or point it at a
local server.

### Coverage Report Not Generating?
```bash
# Clean and rebuild
rm -rf coverage/
npm run test:coverage
```

### Tests Hanging?
- Press `Ctrl+C` to stop
- May be waiting for async operation
- Check for missing `await` keywords

---

## Writing New Tests

### Test Template

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

describe('Feature Name', () => {
  beforeEach(() => {
    // Setup before each test
  });

  afterEach(() => {
    // Cleanup after each test
  });

  describe('Specific Functionality', () => {
    it('should do something when condition met', () => {
      // Arrange
      const input = 'test';

      // Act
      const result = myFunction(input);

      // Assert
      expect(result).toBe('expected');
    });

    it('should handle edge case', () => {
      // Test edge cases, null, undefined, boundaries
    });

    it('should throw on invalid input', () => {
      expect(() => myFunction(null)).toThrow();
    });
  });
});
```

### Best Practices

1. **Test Independence**
   - Each test should run independently
   - No shared state between tests
   - Use `beforeEach` for setup

2. **Descriptive Names**
   - Use `should X when Y` format
   - Be specific and clear
   - Good: `should return 0 when array is empty`
   - Bad: `test array`

3. **AAA Pattern**
   - **Arrange:** Set up test data
   - **Act:** Execute the function
   - **Assert:** Verify the result

4. **Edge Cases**
   - Test null, undefined, empty values
   - Test boundary conditions (0, -1, max)
   - Test error conditions

5. **Mock External Dependencies**
   - Unit tests should not make API calls
   - Use `vi.fn()` to mock functions
   - Use `nock` to mock HTTP requests

---

## Test Metrics & Goals

### Current Performance
- ✅ 31,590 total tests
- ✅ ~20s offline gate (`npm test`)

### Coverage Goals
- ✅ Utilities: 100% (achieved)
- ⚠️ Handlers: 80% (currently 25%)
- ⚠️ Services: 80% (currently 50%)
- ❌ Analytics: 80% (currently 0%)

### Quality Targets
- 100% pass rate on unit and integration tests (both offline)
- <1% flaky test rate
- 80%+ overall code coverage

---

## Documentation

### Detailed Reports
- **Full Analysis:** `.devdocs/reports/TEST_COVERAGE_ANALYSIS_2025.md` (internal)
- **Recommendations:** `.devdocs/reports/TEST_RECOMMENDATIONS.md` (internal)
- **V1.0 Report:** `.devdocs/reports/TEST_COVERAGE_REPORT_V1.0.md` (internal)

### Code Documentation
- **Development Guide:** `CLAUDE.md`
- **Contributing:** `CONTRIBUTING.md`
- **Security:** `SECURITY.md`

---

## Getting Help

### Internal Resources
- Review existing tests in `tests/unit/` for examples
- Check test helpers (when available)
- Read test documentation files

### External Resources
- Vitest Documentation: https://vitest.dev/
- Testing Best Practices: https://testingjavascript.com/

### Reporting Issues
- Flaky tests: Create issue with "flaky-test" label
- Test failures: Include error message and test file
- Coverage gaps: Create issue with "test-coverage" label

---

## Recent Changes

### v1.7.0 (Current)
- Added analytics module (needs tests)
- Enhanced MQTT functionality
- Improved privacy features

### v1.6.1
- Added security tests for coordinate privacy
- Added tests for Markdown injection prevention
- Fixed caching mutation tests
- Performance improvements to river conditions

### v1.0.0
- Added 65 new tests
- Created security test suite (24 tests)
- Created bounds-checking tests (20 tests)
- Created alert-sorting tests (11 tests)
- Expanded config tests (10 new tests)

---

**Last Updated:** November 13, 2025
**Test Framework:** Vitest v4.0.8
**Node Version:** Node.js 22.7.0 or newer to run the server. For the full developer gate, use Node.js 22.13.0 or newer on the Node 22 line, or a current Node 24 release.

**Quick Links:**
- Full analysis report — `.devdocs/reports/TEST_COVERAGE_ANALYSIS_2025.md` (internal)
- Recommendations & action plan — `.devdocs/reports/TEST_RECOMMENDATIONS.md` (internal)
- [Development Guide](../../CLAUDE.md)
