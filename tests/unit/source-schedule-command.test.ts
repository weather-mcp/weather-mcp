/**
 * The arguments of `sources:schedule`, and each command in process with a fake `fetch`, a scratch folder and a fixed clock.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import type { SourceProductId } from '../../src/sources/schema.js';
import { registryEnvironment } from '../../scripts/sources/history/command.js';
import { emptyState } from '../../scripts/sources/history/schema.js';
import type { HistorySeries, HistoryState } from '../../scripts/sources/history/schema.js';
import { writeStore } from '../../scripts/sources/history/store.js';
import { ARTIFACT_NAME, WORKFLOW_FILE } from '../../scripts/sources/schedule/base.js';
import {
  REQUEST_TIMEOUT_MS,
  RERUN_REFUSAL,
  SCHEDULE_USAGE,
  parseScheduleArguments,
  runSchedule,
} from '../../scripts/sources/schedule/command.js';
import type { FetchLike, ScheduleDeps } from '../../scripts/sources/schedule/command.js';

const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const hoursAgo = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString();
const ALIASES = registryEnvironment(NOW).aliases;

const APPROVED: SourceProductId[] = SOURCE_REGISTRY.products
  .filter(product => product.approval.state === 'approved' && 'id' in product.probe)
  .map(product => product.id);

const REPO = 'weather-mcp/weather-mcp';
const REPO_ID = 1089674484;
const API = 'https://api.example.test';
const AUTH = 'ghs_s3kr1tvalue';
const VARIABLES = {
  GITHUB_REPOSITORY: REPO,
  GITHUB_API_URL: API,
  GITHUB_RUN_ATTEMPT: '1',
  WEATHER_GH_AUTH: AUTH,
};

const LISTING = `/repos/${REPO}/actions/artifacts?name=${ARTIFACT_NAME}&per_page=100&page=1`;
const SUCCESS = `/repos/${REPO}/actions/workflows/${WORKFLOW_FILE}/runs?branch=main&status=success&per_page=1`;
const runPath = (id: number): string => `/repos/${REPO}/actions/runs/${id}`;

const artifact = (id: number, runId: number): Record<string, unknown> => ({
  id,
  name: ARTIFACT_NAME,
  expired: false,
  created_at: '2026-12-14T11:23:00Z',
  workflow_run: { id: runId, repository_id: REPO_ID, head_repository_id: REPO_ID, head_branch: 'main' },
});

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

/** Answers by path; an unknown path is a 404. */
function fakeFetch(routes: Record<string, () => Response | Promise<Response>>): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = (url, init) => {
    calls.push({ url, init });
    const path = url.slice(API.length);
    const route = Object.prototype.hasOwnProperty.call(routes, path) ? routes[path] : undefined;
    return Promise.resolve(route === undefined ? json({ message: 'Not Found' }, 404) : route());
  };
  return { fetch, calls };
}

const FOUND_ROUTES = {
  [LISTING]: () => json({ total_count: 1, artifacts: [artifact(555, 777)] }),
  [runPath(777)]: () => json({ id: 777, path: `.github/workflows/${WORKFLOW_FILE}` }),
};

const deps = (fetch: FetchLike, change: Partial<ScheduleDeps> = {}): ScheduleDeps => ({
  nowMs: NOW,
  variables: VARIABLES,
  fetch,
  aliases: ALIASES,
  ...change,
});

let noFetchCalls = 0;
const noFetch: FetchLike = () => {
  noFetchCalls += 1;
  return Promise.reject(new Error('no request expected'));
};
beforeEach(() => {
  noFetchCalls = 0;
});

describe('parseScheduleArguments', () => {
  it('reads each command with its flags', () => {
    expect(parseScheduleArguments(['base'])).toEqual({ command: 'base', baseRun: null, startFresh: false });
    expect(parseScheduleArguments(['base', '--start-fresh'])).toEqual({
      command: 'base',
      baseRun: null,
      startFresh: true,
    });
    expect(parseScheduleArguments(['base', '--base-run', '12345678901'])).toEqual({
      command: 'base',
      baseRun: 12345678901,
      startFresh: false,
    });
    expect(parseScheduleArguments(['due', '--store', 's'])).toEqual({ command: 'due', store: 's', products: null });
    expect(parseScheduleArguments(['due', '--products', ' a,b  c,,\nd ', '--store', 's'])).toEqual({
      command: 'due',
      store: 's',
      products: ['a', 'b', 'c', 'd'],
    });
    expect(parseScheduleArguments(['missed', '--store', 's'])).toEqual({ command: 'missed', store: 's' });
  });

  it.each([
    ['no command', []],
    ['an unknown command', ['frobnicate']],
    ['a prototype word', ['constructor']],
    ['a base run of 0', ['base', '--base-run', '0']],
    ['a base run with a leading 0', ['base', '--base-run', '012']],
    ['a negative base run', ['base', '--base-run', '-5']],
    ['a fractional base run', ['base', '--base-run', '1.5']],
    ['a base run with a sign', ['base', '--base-run', '+5']],
    ['a base run past a safe integer', ['base', '--base-run', '9007199254740993']],
    ['a base run of 21 digits', ['base', '--base-run', '100000000000000000000']],
    ['a base run twice', ['base', '--base-run', '5', '--base-run', '6']],
    ['--start-fresh twice', ['base', '--start-fresh', '--start-fresh']],
    ['--start-fresh with a value', ['base', '--start-fresh', 'true']],
    ['--store on base', ['base', '--store', 's']],
    ['due with no store', ['due']],
    ['an empty product list', ['due', '--store', 's', '--products', ' , ']],
    ['--products on missed', ['missed', '--store', 's', '--products', 'a']],
    ['a missing value', ['missed', '--store']],
  ])('refuses %s', (_name, argv) => {
    expect(parseScheduleArguments(argv)).toEqual({ error: SCHEDULE_USAGE });
  });
});

describe('base', () => {
  it('prints the artifact and run of the base, with the request in the expected form', async () => {
    const { fetch, calls } = fakeFetch(FOUND_ROUTES);
    const result = await runSchedule(['base'], deps(fetch));
    expect(result).toEqual({ stdout: 'base=found\nartifact-id=555\nrun-id=777\n', stderr: '', exitCode: 0 });
    expect(calls.map(call => call.url)).toEqual([`${API}${LISTING}`, `${API}${runPath(777)}`]);
    for (const { init } of calls) {
      expect(init.method).toBe('GET');
      expect(init.redirect).toBe('error');
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.headers).toEqual({
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${AUTH}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'weather-mcp-source-schedule',
      });
    }
  });

  it('drops a trailing slash from the API address', async () => {
    const { fetch, calls } = fakeFetch(FOUND_ROUTES);
    const result = await runSchedule(['base'], deps(fetch, { variables: { ...VARIABLES, GITHUB_API_URL: `${API}/` } }));
    expect(result.exitCode).toBe(0);
    expect(calls[0]?.url).toBe(`${API}${LISTING}`);
  });

  it('answers first when there was never a history', async () => {
    const { fetch } = fakeFetch({
      [LISTING]: () => json({ total_count: 0, artifacts: [] }),
      [SUCCESS]: () => json({ total_count: 0, workflow_runs: [] }),
    });
    expect(await runSchedule(['base'], deps(fetch))).toEqual({ stdout: 'base=first\n', stderr: '', exitCode: 0 });
  });

  it('answers fresh with no request', async () => {
    expect(await runSchedule(['base', '--start-fresh'], deps(noFetch))).toEqual({
      stdout: 'base=fresh\n',
      stderr: '',
      exitCode: 0,
    });
    expect(noFetchCalls).toBe(0);
  });

  it('finds a named base run', async () => {
    const { fetch } = fakeFetch(FOUND_ROUTES);
    const result = await runSchedule(['base', '--base-run', '777'], deps(fetch));
    expect(result.stdout).toBe('base=found\nartifact-id=555\nrun-id=777\n');
  });

  it('finds the older run that is named, not the newest', async () => {
    const newer = { ...artifact(556, 888), created_at: '2026-12-14T12:00:00Z' };
    const { fetch, calls } = fakeFetch({
      [LISTING]: () => json({ total_count: 2, artifacts: [newer, artifact(555, 777)] }),
      [runPath(777)]: () => json({ id: 777, path: `.github/workflows/${WORKFLOW_FILE}` }),
      [runPath(888)]: () => json({ id: 888, path: `.github/workflows/${WORKFLOW_FILE}` }),
    });
    const result = await runSchedule(['base', '--base-run', '777'], deps(fetch));
    expect(result).toEqual({ stdout: 'base=found\nartifact-id=555\nrun-id=777\n', stderr: '', exitCode: 0 });
    expect(calls.map(call => call.url)).toEqual([`${API}${LISTING}`, `${API}${runPath(777)}`]);
  });

  it('exits 1 with the reason and no stdout when there is no safe base', async () => {
    const { fetch } = fakeFetch({
      [LISTING]: () => json({ total_count: 0, artifacts: [] }),
      [SUCCESS]: () => json({ total_count: 1, workflow_runs: [{ id: 1 }] }),
    });
    const result = await runSchedule(['base'], deps(fetch));
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('start-fresh');
    const both = await runSchedule(['base', '--start-fresh', '--base-run', '5'], deps(noFetch));
    expect(both).toMatchObject({ stdout: '', exitCode: 1 });
    expect(noFetchCalls).toBe(0);
  });

  describe('a re-run', () => {
    const at = (attempt: string): Partial<ScheduleDeps> => ({
      variables: { ...VARIABLES, GITHUB_RUN_ATTEMPT: attempt },
    });

    it.each([
      ['start-fresh', ['base', '--start-fresh']],
      ['base-run', ['base', '--base-run', '777']],
    ])('of a %s recovery is refused before any request', async (_name, argv) => {
      expect(await runSchedule(argv, deps(noFetch, at('2')))).toEqual({
        stdout: '',
        stderr: `${RERUN_REFUSAL}\n`,
        exitCode: 1,
      });
      expect(noFetchCalls).toBe(0);
    });

    it('of a recovery at attempt 1 works', async () => {
      expect((await runSchedule(['base', '--start-fresh'], deps(noFetch, at('1')))).stdout).toBe('base=fresh\n');
      expect(noFetchCalls).toBe(0);
      const { fetch } = fakeFetch(FOUND_ROUTES);
      expect((await runSchedule(['base', '--base-run', '777'], deps(fetch, at('1')))).exitCode).toBe(0);
    });

    it('of a plain base works', async () => {
      const { fetch } = fakeFetch(FOUND_ROUTES);
      expect((await runSchedule(['base'], deps(fetch, at('2')))).stdout).toBe('base=found\nartifact-id=555\nrun-id=777\n');
    });
  });

  it.each([
    ['no repository', { GITHUB_REPOSITORY: undefined }],
    ['a bad repository', { GITHUB_REPOSITORY: 'a/b/c' }],
    ['no API address', { GITHUB_API_URL: undefined }],
    ['an API address that is not a URL', { GITHUB_API_URL: 'api.github.com' }],
    ['an API address of another scheme', { GITHUB_API_URL: 'file:///etc' }],
    ['an API address with userinfo', { GITHUB_API_URL: 'https://u:p@api.example.test' }],
    ['an API address with a query', { GITHUB_API_URL: 'https://api.example.test/?x=1' }],
    ['no credential', { WEATHER_GH_AUTH: undefined }],
    ['an empty credential', { WEATHER_GH_AUTH: '' }],
    ['a credential with a line break', { WEATHER_GH_AUTH: 'abc\ndef' }],
    ['no attempt', { GITHUB_RUN_ATTEMPT: undefined }],
    ['an attempt of 0', { GITHUB_RUN_ATTEMPT: '0' }],
    ['an attempt that is not a number', { GITHUB_RUN_ATTEMPT: 'two' }],
  ])('exits 2 with no request for %s, and echoes no value', async (_name, change) => {
    const variables = { ...VARIABLES, ...change };
    for (const argv of [['base'], ['base', '--start-fresh']]) {
      const result = await runSchedule(argv, deps(noFetch, { variables }));
      expect(noFetchCalls).toBe(0);
      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('WEATHER_GH_AUTH');
      for (const value of Object.values(change)) {
        if (value !== undefined && value !== '') expect(result.stderr).not.toContain(value);
      }
    }
  });

  it.each([403, 500])('names only the status of a %i, never its body or headers', async status => {
    const { fetch } = fakeFetch({
      [LISTING]: () =>
        new Response('{"message":"SENTINEL-BODY https://leak.example/x"}', {
          status,
          headers: { 'x-leak': 'SENTINEL-HEADER' },
        }),
    });
    const result = await runSchedule(['base'], deps(fetch));
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(`Could not read the history artifacts (HTTP ${status}).\n`);
    for (const word of ['SENTINEL', 'leak.example', API, AUTH]) expect(result.stderr).not.toContain(word);
  });

  it('refuses a body that is not JSON, and does not echo it', async () => {
    const { fetch } = fakeFetch({ [LISTING]: () => new Response('<html>SENTINEL-BODY</html>', { status: 200 }) });
    const result = await runSchedule(['base'], deps(fetch));
    expect(result).toEqual({ stdout: '', stderr: 'Could not read the history artifacts.\n', exitCode: 1 });
  });

  it('refuses a fetch that throws, and does not echo its error', async () => {
    const fetch: FetchLike = () => Promise.reject(new TypeError('fetch failed SENTINEL https://leak.example'));
    const result = await runSchedule(['base'], deps(fetch));
    expect(result).toEqual({ stdout: '', stderr: 'Could not read the history artifacts.\n', exitCode: 1 });
  });

  it('ends at the deadline a request that never answers and ignores its signal', async () => {
    let signal: AbortSignal | null | undefined;
    const fetch: FetchLike = (_url, init) => {
      signal = init.signal;
      return new Promise<Response>(() => undefined);
    };
    const started = Date.now();
    const result = await runSchedule(['base'], deps(fetch, { timeoutMs: 50 }));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(result).toEqual({ stdout: '', stderr: 'Could not read the history artifacts.\n', exitCode: 1 });
    expect(signal?.aborted).toBe(true);
  });

  it('ends at the deadline a body that never finishes', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"total_count":'));
      },
    });
    const { fetch } = fakeFetch({ [LISTING]: () => new Response(body, { status: 200 }) });
    const result = await runSchedule(['base'], deps(fetch, { timeoutMs: 50 }));
    expect(result).toEqual({ stdout: '', stderr: 'Could not read the history artifacts.\n', exitCode: 1 });
  });

  it('waits 30 s by default', () => {
    expect(REQUEST_TIMEOUT_MS).toBe(30000);
  });
});

describe('due and missed', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'source-schedule-command-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const probeOf = (product: SourceProductId): string => {
    const found = SOURCE_REGISTRY.products.find(one => one.id === product);
    if (found === undefined || !('id' in found.probe)) throw new Error(`no probe for ${product}`);
    return found.probe.id;
  };

  function series(product: SourceProductId, times: readonly string[]): HistorySeries {
    return {
      product,
      scope: 'point',
      probeVersion: 1,
      startedAt: times[0] ?? hoursAgo(0),
      lastRunAt: times[times.length - 1] ?? hoursAgo(0),
      lastEvidenceAt: null,
      lastHealthyAt: null,
      problem: null,
      incident: null,
      lastEnded: null,
      results: times.map(at => ({
        at,
        reason: 'ok',
        held: false,
        probe: probeOf(product) as HistorySeries['results'][number]['probe'],
        elapsedMs: 10,
      })),
    };
  }

  const store = (state: HistoryState): string => {
    const path = join(dir, 'history.json');
    writeStore(path, state, ALIASES, 'create');
    return path;
  };
  const fresh = (): HistoryState => emptyState(hoursAgo(100));
  const run = (...argv: string[]): ReturnType<typeof runSchedule> => runSchedule(argv, deps(noFetch));
  afterEach(() => {
    expect(noFetchCalls).toBe(0);
  });

  it('due: every approved product of a new history, in registry order', async () => {
    expect(APPROVED).toHaveLength(10);
    const result = await run('due', '--store', store(fresh()));
    expect(result).toEqual({ stdout: APPROVED.map(id => `${id}\n`).join(''), stderr: '', exitCode: 0 });
  });

  it('due: only the products old enough', async () => {
    const [first, second, ...rest] = APPROVED;
    if (first === undefined || second === undefined) throw new Error('registry too small');
    const state = {
      ...fresh(),
      series: [series(first, [hoursAgo(6)]), ...rest.map(id => series(id, [hoursAgo(1)]))],
    };
    expect((await run('due', '--store', store(state))).stdout).toBe(`${first}\n${second}\n`);
  });

  it('due: nothing due prints nothing', async () => {
    const state = { ...fresh(), series: APPROVED.map(id => series(id, [hoursAgo(1)])) };
    expect(await run('due', '--store', store(state))).toEqual({ stdout: '', stderr: '', exitCode: 0 });
  });

  it('due: named products are due whatever their age, in registry order', async () => {
    const state = { ...fresh(), series: APPROVED.map(id => series(id, [hoursAgo(1)])) };
    const path = store(state);
    const named = [APPROVED[3], APPROVED[0]].join(', ');
    expect((await run('due', '--store', path, '--products', named)).stdout).toBe(`${APPROVED[0]}\n${APPROVED[3]}\n`);
  });

  it('due: an unknown product exits 2 before the store is read', async () => {
    const result = await run('due', '--store', join(dir, 'absent.json'), '--products', 'no-such-product');
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Unknown product');
  });

  it('missed: lists an open window, and none for a new history', async () => {
    expect((await run('missed', '--store', store(fresh()))).stdout).toBe('## Missed check windows\n\nNone.\n');
    rmSync(join(dir, 'history.json'));
    const [first] = APPROVED;
    if (first === undefined) throw new Error('registry too small');
    const result = await run('missed', '--store', store({ ...fresh(), series: [series(first, [hoursAgo(8)])] }));
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(`- \`${first}\`: no result since`);
  });

  it.each([
    ['missing', undefined],
    ['damaged', '{"format":'],
  ])('a %s store exits 3 with no stdout', async (_name, text) => {
    const path = join(dir, 'bad.json');
    if (text !== undefined) writeFileSync(path, text);
    for (const command of ['due', 'missed']) {
      const result = await run(command, '--store', path);
      expect(result.exitCode).toBe(3);
      expect(result.stdout).toBe('');
    }
  });

  it('a bad argument exits 2 with the usage', async () => {
    expect(await run('due')).toEqual({ stdout: '', stderr: `${SCHEDULE_USAGE}\n`, exitCode: 2 });
  });
});
