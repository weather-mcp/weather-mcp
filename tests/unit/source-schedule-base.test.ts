import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  ARTIFACT_NAME,
  MAX_PAGES,
  PAGE_SIZE,
  RequestFailed,
  WORKFLOW_FILE,
  findBase,
} from '../../scripts/sources/schedule/base.js';
import type { BaseOutcome, FindBaseOptions } from '../../scripts/sources/schedule/base.js';

// Bodies saved from the public API on 2026-12-14: the bundle workflow's artifacts (all from tags),
// one of their runs, and its successful runs on main (none).
const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL(`../fixtures/source-schedule/${name}`, import.meta.url), 'utf8')) as Record<
    string,
    unknown
  >;
const LIVE_ARTIFACTS = fixture('artifacts-weather-mcp-mcpb.json');
const LIVE_RUN = fixture('run-bundle-release.json');
const LIVE_NO_SUCCESS = fixture('runs-bundle-main-success.json');

type Row = Record<string, unknown> & {
  workflow_run: Record<string, unknown> | null;
};

const REPO = 'weather-mcp/weather-mcp';
const REPO_ID = 1089674484;
const FORK_ID = 999000111;
const LIVE_ROW = (LIVE_ARTIFACTS.artifacts as Row[])[0];

/** A row in the live shape, renamed to the history artifact and moved to `main`. */
function row(
  id: number,
  runId: number,
  createdAt: string,
  change: Partial<Row> = {},
  run: Record<string, unknown> = {}
): Row {
  return {
    ...LIVE_ROW,
    id,
    name: ARTIFACT_NAME,
    created_at: createdAt,
    expired: false,
    ...change,
    workflow_run: {
      ...(LIVE_ROW.workflow_run as Record<string, unknown>),
      id: runId,
      repository_id: REPO_ID,
      head_repository_id: REPO_ID,
      head_branch: 'main',
      ...run,
    },
  };
}

const runBody = (id: number, workflowFile = WORKFLOW_FILE): Record<string, unknown> => ({
  ...LIVE_RUN,
  id,
  path: `.github/workflows/${workflowFile}`,
});

const listingPath = (page: number): string =>
  `/repos/${REPO}/actions/artifacts?name=${ARTIFACT_NAME}&per_page=100&page=${page}`;
const runPath = (id: number): string => `/repos/${REPO}/actions/runs/${id}`;
const SUCCESS_PATH = `/repos/${REPO}/actions/workflows/${WORKFLOW_FILE}/runs?branch=main&status=success&per_page=1`;
const ONE_SUCCESS = { total_count: 1, workflow_runs: [runBody(7)] };

type Answer = unknown | Error;

function fakeGet(routes: Record<string, Answer>): {
  get: FindBaseOptions['get'];
  asked: string[];
} {
  const asked: string[] = [];
  const get = (path: string): Promise<unknown> => {
    asked.push(path);
    if (!Object.prototype.hasOwnProperty.call(routes, path)) return Promise.reject(new RequestFailed(404));
    const answer = routes[path];
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(structuredClone(answer));
  };
  return { get, asked };
}

const listing = (rows: readonly Row[], total = rows.length): Record<string, unknown> => ({
  total_count: total,
  artifacts: rows,
});

async function run(
  routes: Record<string, Answer>,
  options: Partial<Pick<FindBaseOptions, 'baseRun' | 'startFresh'>> = {}
): Promise<{ outcome: BaseOutcome; asked: string[] }> {
  const { get, asked } = fakeGet(routes);
  const outcome = await findBase({
    get,
    repository: REPO,
    workflowFile: WORKFLOW_FILE,
    artifactName: ARTIFACT_NAME,
    baseRun: options.baseRun ?? null,
    startFresh: options.startFresh ?? false,
  });
  return { outcome, asked };
}

const GOOD = row(500, 50, '2026-12-14T10:00:00Z');

describe('the constants', () => {
  it('are the settled values', () => {
    expect(WORKFLOW_FILE).toBe('source-health.yml');
    expect(ARTIFACT_NAME).toBe('source-health-history');
    expect(PAGE_SIZE).toBe(100);
    expect(MAX_PAGES).toBe(40);
  });
});

describe('the live bodies', () => {
  it('are in the shape that the reader expects', () => {
    expect(LIVE_ROW.workflow_run).toMatchObject({
      repository_id: REPO_ID,
      head_repository_id: REPO_ID,
    });
    expect(LIVE_RUN.path).toBe('.github/workflows/bundle.yml');
    expect(LIVE_NO_SUCCESS).toEqual({ total_count: 0, workflow_runs: [] });
  });

  it('pick nothing from the bundle artifacts, which all come from tags', async () => {
    const { get, asked } = fakeGet({
      '/repos/weather-mcp/weather-mcp/actions/artifacts?name=weather-mcp-mcpb&per_page=100&page=1': LIVE_ARTIFACTS,
      '/repos/weather-mcp/weather-mcp/actions/workflows/bundle.yml/runs?branch=main&status=success&per_page=1':
        LIVE_NO_SUCCESS,
    });
    const outcome = await findBase({
      get,
      repository: REPO,
      workflowFile: 'bundle.yml',
      artifactName: 'weather-mcp-mcpb',
      baseRun: null,
      startFresh: false,
    });
    expect(outcome).toEqual({ kind: 'first' });
    expect(asked).toHaveLength(2);
  });

  it('find a bundle artifact once its run is on main', async () => {
    const artifacts = (LIVE_ARTIFACTS.artifacts as Row[]).map((one, index) =>
      index === 3
        ? {
            ...one,
            workflow_run: {
              ...(one.workflow_run as Record<string, unknown>),
              head_branch: 'main',
            },
          }
        : one
    );
    const chosen = artifacts[3];
    const runId = (chosen.workflow_run as Record<string, unknown>).id as number;
    const { get, asked } = fakeGet({
      '/repos/weather-mcp/weather-mcp/actions/artifacts?name=weather-mcp-mcpb&per_page=100&page=1': {
        ...LIVE_ARTIFACTS,
        artifacts,
      },
      [runPath(runId)]: { ...LIVE_RUN, id: runId },
    });
    const outcome = await findBase({
      get,
      repository: REPO,
      workflowFile: 'bundle.yml',
      artifactName: 'weather-mcp-mcpb',
      baseRun: null,
      startFresh: false,
    });
    expect(outcome).toEqual({ kind: 'found', artifactId: chosen.id, runId });
    expect(asked).toEqual([
      '/repos/weather-mcp/weather-mcp/actions/artifacts?name=weather-mcp-mcpb&per_page=100&page=1',
      runPath(runId),
    ]);
  });
});

describe('finding the newest history', () => {
  const FORK = row(601, 61, '2026-12-14T11:00:00Z', {}, { head_repository_id: FORK_ID });
  const BRANCH = row(602, 62, '2026-12-14T11:10:00Z', {}, { head_branch: 'feature' });
  const OTHER_WORKFLOW = row(603, 63, '2026-12-14T11:20:00Z');
  const NO_RUN: Row = {
    ...row(604, 64, '2026-12-14T11:30:00Z'),
    workflow_run: null,
  };
  const OTHER_NAME = row(605, 65, '2026-12-14T11:40:00Z', {
    name: 'something-else',
  });

  it('passes over a fork, another branch, a row with no run, another name and another workflow', async () => {
    const { outcome, asked } = await run({
      [listingPath(1)]: listing([GOOD, FORK, BRANCH, OTHER_WORKFLOW, NO_RUN, OTHER_NAME]),
      [runPath(63)]: runBody(63, 'ci.yml'),
      [runPath(50)]: runBody(50),
    });
    expect(outcome).toEqual({ kind: 'found', artifactId: 500, runId: 50 });
    expect(asked).toEqual([listingPath(1), runPath(63), runPath(50)]);
  });

  it('takes a fork row whose head repository is missing as untrusted', async () => {
    const orphan = row(606, 66, '2026-12-14T12:00:00Z', {}, { head_repository_id: null });
    const { outcome, asked } = await run({
      [listingPath(1)]: listing([GOOD, orphan]),
      [runPath(50)]: runBody(50),
    });
    expect(outcome).toEqual({ kind: 'found', artifactId: 500, runId: 50 });
    expect(asked).not.toContain(runPath(66));
  });

  it('orders by the artifact time, not the run', async () => {
    // An older run re-ran and uploaded after the newer run did.
    const rerun = row(700, 40, '2026-12-14T12:00:00Z');
    const { outcome } = await run({
      [listingPath(1)]: listing([GOOD, rerun]),
      [runPath(40)]: runBody(40),
      [runPath(50)]: runBody(50),
    });
    expect(outcome).toEqual({ kind: 'found', artifactId: 700, runId: 40 });
  });

  it('takes the higher ID at the same time, in any row order', async () => {
    const twin = row(501, 51, '2026-12-14T10:00:00Z');
    const older = row(400, 49, '2026-12-14T09:00:00Z');
    const routes = {
      [runPath(50)]: runBody(50),
      [runPath(51)]: runBody(51),
      [runPath(49)]: runBody(49),
    };
    for (const order of [
      [GOOD, twin, older],
      [twin, older, GOOD],
      [older, GOOD, twin],
    ]) {
      const { outcome } = await run({
        ...routes,
        [listingPath(1)]: listing(order),
      });
      expect(outcome).toEqual({ kind: 'found', artifactId: 501, runId: 51 });
    }
  });

  it('passes over an expired row to an older live one', async () => {
    const expired = row(800, 80, '2026-12-14T12:00:00Z', { expired: true });
    const { outcome, asked } = await run({
      [listingPath(1)]: listing([expired, GOOD]),
      [runPath(50)]: runBody(50),
    });
    expect(outcome).toEqual({ kind: 'found', artifactId: 500, runId: 50 });
    expect(asked).not.toContain(runPath(80));
  });
});

describe('lost and first', () => {
  it('is lost when every row has expired, and asks nothing more', async () => {
    const { outcome, asked } = await run({
      [listingPath(1)]: listing([row(500, 50, '2026-12-14T10:00:00Z', { expired: true })]),
    });
    expect(outcome.kind).toBe('refused');
    expect(outcome.kind === 'refused' && outcome.message).toContain('start-fresh');
    expect(asked).toEqual([listingPath(1)]);
  });

  it('is lost with no rows and a successful run', async () => {
    const { outcome, asked } = await run({
      [listingPath(1)]: listing([]),
      [SUCCESS_PATH]: ONE_SUCCESS,
    });
    expect(outcome.kind === 'refused' && outcome.message).toContain('start-fresh');
    expect(asked).toEqual([listingPath(1), SUCCESS_PATH]);
  });

  it('is lost when only another workflow has rows and this one has succeeded', async () => {
    const { outcome } = await run({
      [listingPath(1)]: listing([GOOD]),
      [runPath(50)]: runBody(50, 'ci.yml'),
      [SUCCESS_PATH]: ONE_SUCCESS,
    });
    expect(outcome.kind).toBe('refused');
  });

  it('is first with no rows and no successful run', async () => {
    const { outcome, asked } = await run({
      [listingPath(1)]: listing([]),
      [SUCCESS_PATH]: LIVE_NO_SUCCESS,
    });
    expect(outcome).toEqual({ kind: 'first' });
    expect(asked).toEqual([listingPath(1), SUCCESS_PATH]);
  });

  it('is first when only forks, other branches and other workflows have rows', async () => {
    const { outcome } = await run({
      [listingPath(1)]: listing([
        row(601, 61, '2026-12-14T11:00:00Z', {}, { head_repository_id: FORK_ID }),
        row(602, 62, '2026-12-14T11:00:00Z', {}, { head_branch: 'feature' }),
        row(603, 63, '2026-12-14T11:00:00Z'),
      ]),
      [runPath(63)]: runBody(63, 'ci.yml'),
      [SUCCESS_PATH]: LIVE_NO_SUCCESS,
    });
    expect(outcome).toEqual({ kind: 'first' });
  });

  it.each([
    ['rejects', new RequestFailed(500)],
    ['has no count', { workflow_runs: [] }],
    ['has no list', { total_count: 0 }],
    ['counts none but lists one', { total_count: 0, workflow_runs: [runBody(7)] }],
    ['is not an object', 'maintenance'],
  ])('is refused, never first, when the successful-run list %s', async (_name, answer) => {
    const { outcome } = await run({
      [listingPath(1)]: listing([]),
      [SUCCESS_PATH]: answer,
    });
    expect(outcome.kind).toBe('refused');
  });
});

describe('the listing', () => {
  const page = (from: number, count: number): Row[] =>
    Array.from({ length: count }, (_unused, index) =>
      row(from + index, 9000 + from + index, '2026-12-01T00:00:00Z', {}, { head_branch: 'old' })
    );

  const BAD_LISTING = 'The list of history artifacts is not in the expected form.';
  it.each([
    ['rejects', new RequestFailed(403), 'Could not read the history artifacts (HTTP 403).'],
    ['rejects with no status', new Error('socket hang up'), 'Could not read the history artifacts.'],
    ['has no artifacts list', { total_count: 0 }, BAD_LISTING],
    ['has a string for its list', { total_count: 0, artifacts: '' }, BAD_LISTING],
    ['has no count', { artifacts: [] }, BAD_LISTING],
    ['has a negative count', { total_count: -1, artifacts: [] }, BAD_LISTING],
    ['is short of its count', { total_count: 2, artifacts: [GOOD] }, 'The list of history artifacts ended short of its count.'],
    ['is HTML', '<html>maintenance</html>', BAD_LISTING],
    ['is null', null, BAD_LISTING],
  ])('is refused when it %s', async (_name, answer, message) => {
    // Every later route is good, so only the listing can have stopped the read.
    const { outcome, asked } = await run({
      [listingPath(1)]: answer,
      [runPath(50)]: runBody(50),
      [SUCCESS_PATH]: ONE_SUCCESS,
    });
    expect(outcome).toEqual({ kind: 'refused', message });
    expect(asked).toEqual([listingPath(1)]);
  });

  it('names the status and nothing else of a failed request', async () => {
    const { outcome } = await run({ [listingPath(1)]: new RequestFailed(403) });
    expect(outcome).toEqual({
      kind: 'refused',
      message: 'Could not read the history artifacts (HTTP 403).',
    });
    const plain = await run({
      [listingPath(1)]: new Error('secret body text'),
    });
    expect(plain.outcome).toEqual({
      kind: 'refused',
      message: 'Could not read the history artifacts.',
    });
  });

  it.each([
    ['an ID of 0', { id: 0 }],
    ['a string ID', { id: '500' }],
    ['an unsafe ID', { id: 2 ** 53 }],
    ['a time that does not parse', { created_at: 'yesterday' }],
    ['a time with no zone', { created_at: '2026-12-14T10:00:00' }],
    ['a missing time', { created_at: undefined }],
    ['no expired flag', { expired: 'no' }],
    ['no name', { name: null }],
  ])('refuses the listing for a row with %s', async (_name, change) => {
    const bad = { ...GOOD, ...change };
    const { outcome, asked } = await run({
      [listingPath(1)]: listing([bad]),
      [runPath(50)]: runBody(50),
      [SUCCESS_PATH]: ONE_SUCCESS,
    });
    expect(outcome).toEqual({ kind: 'refused', message: BAD_LISTING });
    expect(asked).toEqual([listingPath(1)]);
  });

  it.each([
    ['a string', 'run'],
    [
      'no run ID',
      {
        repository_id: REPO_ID,
        head_repository_id: REPO_ID,
        head_branch: 'main',
      },
    ],
    ['no repository ID', { id: 50, head_repository_id: REPO_ID, head_branch: 'main' }],
  ])('refuses the listing for a workflow run that is %s', async (_name, workflowRun) => {
    const { outcome, asked } = await run({
      [listingPath(1)]: listing([{ ...GOOD, workflow_run: workflowRun } as Row]),
      [runPath(50)]: runBody(50),
      [SUCCESS_PATH]: ONE_SUCCESS,
    });
    expect(outcome).toEqual({ kind: 'refused', message: BAD_LISTING });
    expect(asked).toEqual([listingPath(1)]);
  });

  it('refuses a row that is not an object', async () => {
    const { outcome, asked } = await run({
      [listingPath(1)]: { total_count: 2, artifacts: [GOOD, null] },
      [runPath(50)]: runBody(50),
      [SUCCESS_PATH]: ONE_SUCCESS,
    });
    expect(outcome).toEqual({ kind: 'refused', message: BAD_LISTING });
    expect(asked).toEqual([listingPath(1)]);
  });

  it('reads a second page', async () => {
    const { outcome, asked } = await run({
      [listingPath(1)]: listing(page(1000, 100), 101),
      [listingPath(2)]: listing([GOOD], 101),
      [runPath(50)]: runBody(50),
    });
    expect(outcome).toEqual({ kind: 'found', artifactId: 500, runId: 50 });
    expect(asked).toEqual([listingPath(1), listingPath(2), runPath(50)]);
  });

  it('keeps the largest count of any page', async () => {
    // Page 2 drops its count to the rows read so far; page 1 said 102.
    const { outcome } = await run({
      [listingPath(1)]: listing(page(1000, 100), 102),
      [listingPath(2)]: listing([GOOD], 0),
      [runPath(50)]: runBody(50),
    });
    expect(outcome.kind).toBe('refused');
  });

  it('counts a row repeated across pages once', async () => {
    const first = page(1000, 100);
    const { outcome } = await run({
      [listingPath(1)]: listing(first, 101),
      [listingPath(2)]: listing([first[0]], 101),
      [SUCCESS_PATH]: LIVE_NO_SUCCESS,
    });
    expect(outcome).toEqual({ kind: 'refused', message: 'The list of history artifacts ended short of its count.' });
  });

  it('refuses an empty page short of the count', async () => {
    const { outcome, asked } = await run({
      [listingPath(1)]: listing(page(1000, 100), 150),
      [listingPath(2)]: listing([], 150),
    });
    expect(outcome.kind).toBe('refused');
    expect(asked).toEqual([listingPath(1), listingPath(2)]);
  });

  it('reads 40 pages and refuses a 41st', async () => {
    const routes: Record<string, Answer> = {};
    for (let number = 1; number <= 41; number += 1)
      routes[listingPath(number)] = listing(page(number * 1000, 100), 4001);
    const { outcome, asked } = await run(routes);
    expect(outcome).toEqual({ kind: 'refused', message: 'The list of history artifacts has too many pages.' });
    expect(asked).toHaveLength(40);
    expect(asked[39]).toBe(listingPath(40));
  });

  it('accepts 40 full pages that meet the count', async () => {
    const routes: Record<string, Answer> = { [SUCCESS_PATH]: LIVE_NO_SUCCESS };
    for (let number = 1; number <= 40; number += 1)
      routes[listingPath(number)] = listing(page(number * 1000, 100), 4000);
    const { outcome, asked } = await run(routes);
    expect(outcome).toEqual({ kind: 'first' });
    expect(asked).toHaveLength(41);
  });

  it('finds its base in a listing of 2,161 rows', async () => {
    // 2,160 hourly uploads in 90 days, plus one more; the usable row sits on the last page.
    const routes: Record<string, Answer> = { [runPath(50)]: runBody(50) };
    for (let number = 1; number <= 22; number += 1) {
      const rows = number < 22 ? page(number * 1000, 100) : [...page(number * 1000, 60), GOOD];
      routes[listingPath(number)] = listing(rows, 2161);
    }
    const { outcome, asked } = await run(routes);
    expect(outcome).toEqual({ kind: 'found', artifactId: 500, runId: 50 });
    expect(asked).toHaveLength(23);
  });
});

describe('the run lookup', () => {
  it.each([
    ['rejects', new RequestFailed(500), 'Could not read a workflow run (HTTP 500).'],
    ['has another ID', runBody(51), 'A workflow run is not in the expected form.'],
    ['has no path', { ...runBody(50), path: undefined }, 'A workflow run is not in the expected form.'],
    ['is not an object', [], 'A workflow run is not in the expected form.'],
  ])('refuses, and never tries the next row, when it %s', async (_name, answer, message) => {
    const older = row(400, 49, '2026-12-14T09:00:00Z');
    const { outcome, asked } = await run({
      [listingPath(1)]: listing([GOOD, older]),
      [runPath(50)]: answer,
      [runPath(49)]: runBody(49),
      [SUCCESS_PATH]: ONE_SUCCESS,
    });
    expect(outcome).toEqual({ kind: 'refused', message });
    expect(asked).toEqual([listingPath(1), runPath(50)]);
  });
});

describe('base-run', () => {
  const NEWER = row(900, 90, '2026-12-14T13:00:00Z');

  it('finds the artifact of that run, not the newest', async () => {
    const { outcome, asked } = await run(
      {
        [listingPath(1)]: listing([NEWER, GOOD]),
        [runPath(50)]: runBody(50),
        [runPath(90)]: runBody(90),
      },
      { baseRun: 50 }
    );
    expect(outcome).toEqual({ kind: 'found', artifactId: 500, runId: 50 });
    expect(asked).toEqual([listingPath(1), runPath(50)]);
  });

  it('refuses an unknown run', async () => {
    const { outcome, asked } = await run(
      { [listingPath(1)]: listing([GOOD]), [runPath(50)]: runBody(50), [SUCCESS_PATH]: ONE_SUCCESS },
      { baseRun: 77 }
    );
    expect(outcome).toEqual({ kind: 'refused', message: 'The base run has no history artifact on main.' });
    expect(asked).toEqual([listingPath(1)]);
  });

  it('refuses an expired one', async () => {
    const { outcome, asked } = await run(
      {
        [listingPath(1)]: listing([row(500, 50, '2026-12-14T10:00:00Z', { expired: true })]),
      },
      { baseRun: 50 }
    );
    expect(outcome).toEqual({
      kind: 'refused',
      message: 'The history of the base run has expired.',
    });
    expect(asked).toEqual([listingPath(1)]);
  });

  it('refuses one from a fork', async () => {
    const fork = row(500, 50, '2026-12-14T10:00:00Z', {}, { head_repository_id: FORK_ID });
    const { outcome, asked } = await run(
      { [listingPath(1)]: listing([fork]), [runPath(50)]: runBody(50) },
      { baseRun: 50 }
    );
    expect(outcome.kind).toBe('refused');
    expect(asked).toEqual([listingPath(1)]);
  });

  it('refuses another workflow run', async () => {
    const { outcome } = await run(
      {
        [listingPath(1)]: listing([GOOD]),
        [runPath(50)]: runBody(50, 'ci.yml'),
      },
      { baseRun: 50 }
    );
    expect(outcome).toEqual({
      kind: 'refused',
      message: 'The base run is not a run of the scheduled workflow.',
    });
  });

  it.each([0, -1, 1.5, 2 ** 53])('refuses the run ID %s before any request', async baseRun => {
    const { outcome, asked } = await run({ [listingPath(1)]: listing([GOOD]) }, { baseRun });
    expect(outcome.kind).toBe('refused');
    expect(asked).toEqual([]);
  });
});

describe('start-fresh', () => {
  it('asks nothing', async () => {
    const { outcome, asked } = await run({}, { startFresh: true });
    expect(outcome).toEqual({ kind: 'fresh' });
    expect(asked).toEqual([]);
  });

  it('is refused with base-run, before any request', async () => {
    const { outcome, asked } = await run({}, { startFresh: true, baseRun: 50 });
    expect(outcome.kind).toBe('refused');
    expect(asked).toEqual([]);
  });
});

describe('the repository name', () => {
  it.each(['weather-mcp', 'a/b/c', '../x/y', 'a/b?x=1', ''])('refuses %j before any request', async repository => {
    const { get, asked } = fakeGet({});
    const outcome = await findBase({
      get,
      repository,
      workflowFile: WORKFLOW_FILE,
      artifactName: ARTIFACT_NAME,
      baseRun: null,
      startFresh: false,
    });
    expect(outcome.kind).toBe('refused');
    expect(asked).toEqual([]);
  });
});
