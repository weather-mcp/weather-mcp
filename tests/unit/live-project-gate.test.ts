/** Which starts of Vitest hold the `live` project (plan-small-faults-1225b D4). Starts nothing. */
import { parseCLI } from 'vitest/node';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { asksForLive, liveProjectAllowed, LIVE_PROJECT_REFUSAL } from '../helpers/liveProjectGate.js';

/** As `vitest.config.ts` asks, with Vitest's own reading of the command line. */
const allowed = (command: string, env: { event?: string; suite?: string } = {}): boolean =>
  liveProjectAllowed({
    filters: parseCLI(`vitest ${command}`).filter,
    lifecycleEvent: env.event,
    liveSuite: env.suite,
  });

describe('liveProjectAllowed', () => {
  it.each([
    ['the npm script', 'run --project live', { event: 'test:live' }],
    ['the count script', 'run', { suite: 'all' }],
    ['a file', 'run --project live tests/live/usdm.test.ts', {}],
    ['a file among others', 'run tests/unit/cache.test.ts tests/live/usdm.test.ts', {}],
    ['a file after an option', 'run --reporter=verbose ./tests/live/usdm.test.ts', {}],
    ['a file with its line', 'run tests/live/usdm.test.ts:12', {}],
    ['an absolute path', 'run /srv/app/tests/live/usdm.test.ts', {}],
    ['the directory', 'list tests/live', {}],
  ])('yes: %s', (_label, command, env) => {
    expect(allowed(command, env)).toBe(true);
  });

  it('yes: a path with backslashes', () => {
    const filters = ['C:\\app\\tests\\live\\usdm.test.ts'];
    expect(liveProjectAllowed({ filters, lifecycleEvent: undefined, liveSuite: undefined })).toBe(true);
  });

  it.each([
    ['a bare run', 'run', {}],
    ['the project alone', 'run --project live', {}],
    ['a word that is no path', 'run --project live usdm', {}],
    ['a live file that is left out', 'run --exclude tests/live/usdm.test.ts', {}],
    ['a report file with such a path', 'run --project live --outputFile tests/live/result.json', {}],
    ['a unit file with "live" in its name', 'run tests/unit/live-verdict-wiring.test.ts', {}],
    ['a directory whose name only starts so', 'run tests/live-notes/a.test.ts', {}],
    ['npm test', 'run --project unit', { event: 'test' }],
    ['npx', 'run', { event: 'npx' }],
    ['another value of LIVE_SUITE', 'run', { suite: 'true' }],
  ])('no: %s', (_label, command, env) => {
    expect(allowed(command, env)).toBe(false);
  });
});

describe('asksForLive', () => {
  it.each([
    [['run', '--project', 'live'], true],
    [['run', '--project=live'], true],
    [['run', '--project', 'unit', '--project', 'live'], true],
    [['run', '--project', 'unit'], false],
    [['run', 'live'], false],
    [['run'], false],
  ])('%j: %s', (argv, expected) => {
    expect(asksForLive(argv)).toBe(expected);
  });
});

describe('vitest.config.ts', () => {
  const realArgv = process.argv;
  afterEach(() => {
    process.argv = realArgv;
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  /** The projects of the real config for one start. Loading the config runs no test. */
  async function projects(args: string[], env: { event?: string; suite?: string } = {}): Promise<unknown[]> {
    process.argv = ['node', 'vitest', ...args];
    vi.stubEnv('npm_lifecycle_event', env.event);
    vi.stubEnv('LIVE_SUITE', env.suite);
    vi.resetModules();
    const { default: config } = await import('../../vitest.config.js') as {
      default: { test?: { projects?: unknown[] } };
    };
    return (config.test?.projects ?? []).map(project => (project as { test: { name: string } }).test.name);
  }

  it.each([
    ['a named live file', ['run', 'tests/live/usdm.test.ts'], {}],
    ['the project and a named live file', ['run', '--project', 'live', 'tests/live/usdm.test.ts'], {}],
    ['the npm script', ['run', '--project', 'live'], { event: 'test:live' }],
    ['the count script', ['run'], { suite: 'all' }],
  ])('has the live project for %s', async (_label, args, env) => {
    expect(await projects(args, env)).toEqual(['unit', 'integration', 'live']);
  });

  it.each([
    ['a bare run', ['run']],
    ['a live file that is left out', ['run', '--exclude', 'tests/live/usdm.test.ts']],
    ['arguments that the parser refuses', ['run', '"tests/live/usdm.test.ts']],
  ])('has only the offline projects for %s', async (_label, args) => {
    expect(await projects(args)).toEqual(['unit', 'integration']);
  });

  it.each([
    ['the project alone', ['run', '--project', 'live']],
    ['the project with a live file left out', ['run', '--project=live', '--exclude', 'tests/live/usdm.test.ts']],
  ])('refuses %s', async (_label, args) => {
    await expect(projects(args)).rejects.toThrow(LIVE_PROJECT_REFUSAL);
  });
});
