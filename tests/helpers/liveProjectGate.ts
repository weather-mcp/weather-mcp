/**
 * Whether this start of Vitest may hold the `live` project, whose tests ask real services. Pure:
 * `vitest.config.ts` passes the arguments and the environment. Without this gate, a bare
 * `vitest run`, or one whose computed file list came out empty, runs every live test.
 */

/** The error for a start that names the live project and no live file. */
export const LIVE_PROJECT_REFUSAL =
  'The live tests ask real services. Run all with "npm run test:live", ' +
  'or name a file: "npx vitest run --project live tests/live/<file>.test.ts".';

export interface LiveProjectRequest {
  /**
   * The positional file filters, as Vitest's own parser reads them. Never the raw arguments: the path
   * in `--exclude tests/live/x.test.ts` is no file list, and that start would run all the other files.
   */
  filters: readonly string[];
  /** `npm_lifecycle_event`: the npm script that started this process. */
  lifecycleEvent: string | undefined;
  /** `LIVE_SUITE`: `all` for a tool that counts every declared test and runs none. */
  liveSuite: string | undefined;
}

/** True when the start asks for the live tests: by the npm script, by `LIVE_SUITE=all`, or by a path in `tests/live`. */
export function liveProjectAllowed({ filters, lifecycleEvent, liveSuite }: LiveProjectRequest): boolean {
  return (
    lifecycleEvent === 'test:live' ||
    liveSuite === 'all' ||
    filters.some(filter => /(?:^|\/)tests\/live(?:\/|$)/.test(filter.replaceAll('\\', '/')))
  );
}

/** `--project live` or `--project=live`. */
export function asksForLive(argv: readonly string[]): boolean {
  return argv.some((arg, i) => arg === '--project=live' || (arg === 'live' && argv[i - 1] === '--project'));
}
