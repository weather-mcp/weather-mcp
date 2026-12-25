import { defineConfig } from 'vitest/config';
import { parseCLI } from 'vitest/node';
import { asksForLive, liveProjectAllowed, LIVE_PROJECT_REFUSAL } from './tests/helpers/liveProjectGate.js';

const argv = process.argv.slice(2);

/** The files named on the command line. None when Vitest's parser refuses the arguments: then no live test runs. */
function fileFilters(): string[] {
  try {
    return parseCLI(['vitest', ...argv]).filter;
  } catch {
    return [];
  }
}

const live = liveProjectAllowed({
  filters: fileFilters(),
  lifecycleEvent: process.env.npm_lifecycle_event,
  liveSuite: process.env.LIVE_SUITE,
});
if (!live && asksForLive(argv)) {
  throw new Error(LIVE_PROJECT_REFUSAL);
}

export default defineConfig({
  test: {
    // Scope collection to the tests tree. Without this, vitest falls back to
    // its default glob (`**/*.{test,spec}.?(c|m)[jt]s?(x)`), which reaches any
    // stray test file elsewhere in the repo — gitignored scratch directories
    // included, since a glob does not consult .gitignore. That silently inflates
    // the suite, and the test count is pinned in the README badge, the README
    // body, and CLAUDE.md, and checked against the live count by
    // ./scripts/check-doc-versions.sh.
    // Three projects. `unit` runs under tests/setup/no-network.ts, which refuses
    // every outbound socket. `integration` is offline too: it may open loopback
    // servers, and nothing else. `live` is the only project that reaches real
    // upstreams; it runs serially, with one retry and a timeout above the 55 s
    // tool budget plus the 10 s lightning window.
    //
    // `unit` and `integration` first load tests/setup/clean-env.ts, which clears the
    // server settings of the shell. `live` does not: its optional keys come from there.
    // They then load tests/setup/locale.ts, so a computer set to another language gives
    // the same result.
    //
    // `npm test` (and CI, and publish.yml) runs `--project unit --project
    // integration`. `npm run test:live` runs `--project live`. Every other start
    // has the `live` project only when it names a path in `tests/live` or sets
    // LIVE_SUITE=all (tests/helpers/liveProjectGate.ts), so a bare `vitest run`
    // runs the two offline projects.
    projects: [
      {
        test: {
          name: 'unit',
          globals: true,
          environment: 'node',
          include: ['tests/unit/**/*.test.ts'],
          setupFiles: ['tests/setup/clean-env.ts', 'tests/setup/locale.ts', 'tests/setup/no-network.ts'],
        },
      },
      {
        test: {
          name: 'integration',
          globals: true,
          environment: 'node',
          include: ['tests/integration/**/*.test.ts'],
          setupFiles: ['tests/setup/clean-env.ts', 'tests/setup/locale.ts', 'tests/setup/loopback-only.ts'],
          // Many of these tests start child processes, and on a loaded computer one such
          // start can take over a second. The default of 5 s then fails a test that is right.
          testTimeout: 30_000,
        },
      },
      ...(live ? [{
        test: {
          name: 'live',
          globals: true,
          environment: 'node',
          include: ['tests/live/**/*.test.ts'],
          testTimeout: 120_000,
          hookTimeout: 120_000,
          fileParallelism: false,
          retry: 1,
        },
      }] : []),
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: [
        'node_modules/',
        'dist/',
        '**/*.d.ts',
        '**/*.config.*',
        '**/tests/**',
      ],
      // Floors measured 2026-12-09 (first eight) and 2026-12-24 (last nine) and rounded
      // down. A run below a floor fails; a rise is not required. CLAUDE.md "Coverage
      // floors" names this.
      thresholds: {
        'src/utils/cache.ts': { lines: 100, statements: 100, functions: 100, branches: 100 },
        'src/utils/validation.ts': { lines: 100, statements: 99, functions: 100, branches: 99 },
        'src/utils/units.ts': { lines: 100, statements: 100, functions: 100, branches: 100 },
        'src/utils/temperatureConversion.ts': { lines: 100, statements: 100, functions: 100, branches: 100 },
        'src/utils/unitFormat.ts': { lines: 100, statements: 98, functions: 100, branches: 97 },
        'src/utils/unitPreferences.ts': { lines: 96, statements: 94, functions: 100, branches: 92 },
        'src/config/units.ts': { lines: 88, statements: 85, functions: 100, branches: 92 },
        'src/errors/ApiError.ts': { lines: 100, statements: 100, functions: 100, branches: 92 },
        'src/handlers/alertsHandler.ts': { lines: 99, statements: 99, functions: 100, branches: 96 },
        'src/services/nationalCap.ts': { lines: 98, statements: 98, functions: 98, branches: 93 },
        'src/utils/capActiveFilter.ts': { lines: 100, statements: 100, functions: 100, branches: 100 },
        'src/handlers/lightningHandler.ts': { lines: 100, statements: 100, functions: 100, branches: 99 },
        'src/handlers/wildfireHandler.ts': { lines: 99, statements: 99, functions: 100, branches: 96 },
        'src/services/noaa.ts': { lines: 98, statements: 98, functions: 100, branches: 95 },
        'src/server/httpApp.ts': { lines: 94, statements: 93, functions: 100, branches: 90 },
        'src/server/tokenVerifier.ts': { lines: 93, statements: 94, functions: 100, branches: 96 },
        'src/services/locationStore.ts': { lines: 95, statements: 95, functions: 100, branches: 91 },
      },
    },
  },
});
