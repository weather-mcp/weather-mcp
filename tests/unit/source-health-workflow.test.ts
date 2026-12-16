/**
 * The scheduled weather source check (.github/workflows/source-health.yml), read as text: the root install has no
 * YAML parser. The base step's script is taken from the file and run under the shell GitHub Actions uses, with a
 * stub npm that logs every call.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ARTIFACT_NAME, WORKFLOW_FILE } from '../../scripts/sources/schedule/base.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const STEP_SCRIPT = 'scripts/sources/scheduled-run.sh';

const read = (file: string): string =>
  readFileSync(join(ROOT, '.github/workflows', file), 'utf8').replace(/\r\n/g, '\n');

/** A workflow's lines, without blank lines and comment lines. A trailing comment on a code line stays. */
const codeLines = (file: string): string[] =>
  read(file)
    .split('\n')
    .filter((line) => line.trim() !== '' && !/^\s*#/.test(line));

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** The lines nested under the first line that `at` points to, up to the next line at its indent or less. */
function nested(source: readonly string[], at: number): string[] {
  if (at === -1) return [];
  const indent = indentOf(source[at] ?? '');
  const rest = source.slice(at + 1);
  const end = rest.findIndex((line) => indentOf(line) <= indent);
  return end === -1 ? rest : rest.slice(0, end);
}

/** `key: value` lines straight under a block, trimmed, trailing comments removed. */
const entries = (block: readonly string[]): string[] => {
  const indent = Math.min(...block.map(indentOf));
  return block.filter((line) => indentOf(line) === indent).map((line) => line.trim().replace(/\s+#.*$/, ''));
};

const lines = codeLines(WORKFLOW_FILE);
const all = lines.join('\n');
const jobsAt = lines.indexOf('jobs:');
const top = lines.slice(0, jobsAt);
const jobNames = lines.slice(jobsAt + 1).filter((line) => indentOf(line) === 2).map((line) => line.trim());
const job = nested(lines, lines.indexOf('  check:'));

/** The steps of the job, each as its lines. */
const steps: string[][] = (() => {
  const result: string[][] = [];
  for (const line of nested(job, job.indexOf('    steps:'))) {
    if (line.startsWith('      - ')) result.push([line.replace('      - ', '        ')]);
    else result.at(-1)?.push(line);
  }
  return result;
})();

/** The inline value of `key:` straight under a step. */
const field = (step: readonly string[], key: string): string | undefined => {
  const line = step.find((each) => indentOf(each) === 8 && each.trim().startsWith(`${key}:`));
  return line?.trim().slice(key.length + 1).trim().replace(/\s+#.*$/, '');
};
const sub = (step: readonly string[], key: string): string[] =>
  entries(nested(step, step.findIndex((each) => indentOf(each) === 8 && each.trim() === `${key}:`)));

const titles = steps.map((step) => field(step, 'name'));
const step = (title: string): string[] => {
  const found = steps.filter((each) => field(each, 'name') === title);
  expect(found, title).toHaveLength(1);
  return found[0] as string[];
};

/** The text of a step's `run:` as YAML gives it: a literal block loses its indent and keeps one final newline. */
function runText(file: string, title: string): string | undefined {
  const raw = read(file).split('\n');
  const nameAt = raw.findIndex((line) => line === `      - name: ${title}`);
  if (nameAt === -1) return undefined;
  // The step ends at the next line back at the step's indent or less; blank lines belong to it.
  const after = raw.slice(nameAt + 1);
  const end = after.findIndex((line) => line.trim() !== '' && indentOf(line) <= 6);
  const stepLines = end === -1 ? after : after.slice(0, end);
  const at = stepLines.findIndex((line) => line.startsWith('        run:'));
  if (at === -1) return undefined;
  const inline = (stepLines[at] as string).slice('        run:'.length).trim();
  if (inline !== '|') return inline;
  const body: string[] = [];
  for (const line of stepLines.slice(at + 1)) {
    if (line.trim() !== '' && indentOf(line) <= 8) break;
    body.push(line);
  }
  while (body.length > 0 && (body.at(-1) as string).trim() === '') body.pop();
  const indent = indentOf(body[0] ?? '');
  return `${body.map((line) => line.slice(indent)).join('\n')}\n`;
}

const pinsOf = (file: string): Map<string, Set<string>> => {
  const pins = new Map<string, Set<string>>();
  for (const match of read(file).matchAll(/\buses: ([\w./-]+)@([0-9a-f]{40}) # (v\d+\.\d+\.\d+)$/gm)) {
    const key = match[1] as string;
    pins.set(key, (pins.get(key) ?? new Set()).add(`${match[2]} ${match[3]}`));
  }
  return pins;
};

const count = (text: string, part: string): number => text.split(part).length - 1;

describe('source-health.yml triggers and guard', () => {
  it('runs four times an hour and by hand, and on nothing else', () => {
    const on = entries(nested(top, top.indexOf('on:')));
    expect(on).toEqual(['schedule:', 'workflow_dispatch:']);
    expect(entries(nested(top, top.indexOf('  schedule:')))).toEqual(["- cron: '8,23,38,53 * * * *'"]);
    expect(all).not.toMatch(/\b(push|pull_request|pull_request_target|workflow_run|workflow_call|repository_dispatch|release):/);
  });

  it('takes the three dispatch inputs, each off by default', () => {
    const inputs = nested(top, top.indexOf('    inputs:'));
    expect(entries(inputs)).toEqual(['products:', 'base-run:', 'start-fresh:']);
    const input = (name: string): string[] =>
      entries(nested(inputs, inputs.indexOf(`      ${name}:`))).filter((line) => !line.startsWith('description:'));
    expect(input('products')).toEqual(['required: false', 'type: string', "default: ''"]);
    expect(input('base-run')).toEqual(['required: false', 'type: string', "default: ''"]);
    expect(input('start-fresh')).toEqual(['required: false', 'type: boolean', 'default: false']);
  });

  it('has one job, which runs only on main of this repository', () => {
    expect(jobNames).toEqual(['check:']);
    expect(entries(job).filter((line) => line.startsWith('if:'))).toEqual([
      "if: github.repository == 'weather-mcp/weather-mcp' && github.ref == 'refs/heads/main'",
    ]);
    expect(entries(job)).toContain('runs-on: ubuntu-latest');
    expect(entries(job)).toContain('timeout-minutes: 15');
    expect(entries(nested(job, job.indexOf('    defaults:')))).toEqual(['run:']);
    expect(entries(nested(job, job.indexOf('      run:')))).toEqual(['shell: bash']);
  });
});

describe('source-health.yml permissions and credentials', () => {
  it('grants nothing at the top and only reads in the job', () => {
    expect(top).toContain('permissions: {}');
    expect(count(all, 'permissions:')).toBe(2);
    expect(entries(nested(job, job.indexOf('    permissions:')))).toEqual(['contents: read', 'actions: read']);
    expect(all).not.toMatch(/\bwrite\b|write-all|id-token|issues:|packages:|pull-requests:/);
  });

  it('runs one at a time, and never cancels a run in progress', () => {
    expect(entries(nested(top, top.indexOf('concurrency:')))).toEqual(['group: source-health', 'cancel-in-progress: false']);
    expect(count(all, 'concurrency:')).toBe(1);
  });

  it('gives the job credential to the base step and the download only, and reads no repository secrets', () => {
    expect(count(all, 'github.token')).toBe(2);
    expect(all).not.toContain('secrets.');
    expect(sub(step('Find the history to build on'), 'env')).toContain('WEATHER_GH_AUTH: ${{ github.token }}');
    expect(sub(step('Download the history'), 'with')).toContainEqual(expect.stringMatching(/^github-token\x3a \$\{\{ github\.token \}\}$/));
    expect(sub(step('Check out'), 'with')).toEqual(['persist-credentials: false']);
  });

  it('keeps no npm cache', () => {
    expect(all).not.toMatch(/\bcache\b/);
    expect(sub(step('Set up Node'), 'with')).toEqual(['node-version: 22']);
  });
});

describe('source-health.yml steps', () => {
  it('has these steps, in this order', () => {
    expect(titles).toEqual([
      'Check out',
      'Set up Node',
      'Update npm',
      'Install dependencies',
      'Find the history to build on',
      'Download the history',
      'Check the due sources',
      'Upload the history',
    ]);
  });

  it('lets only the download and the upload be skipped, and no step fail quietly', () => {
    const conditional = steps.filter((each) => field(each, 'if') !== undefined).map((each) => field(each, 'name'));
    expect(conditional).toEqual(['Download the history', 'Upload the history']);
    expect(field(step('Download the history'), 'if')).toBe("steps.base.outputs.base == 'found'");
    expect(field(step('Upload the history'), 'if')).toBe("steps.run.outputs.upload == 'true'");
    expect(count(all, 'if:')).toBe(3);
    expect(all).not.toContain('continue-on-error');
  });

  it('puts no expression inside a script', () => {
    const runs = titles.map((title) => runText(WORKFLOW_FILE, title ?? '')).filter((run) => run !== undefined);
    expect(runs).toHaveLength(4);
    expect(runs.length).toBe(steps.filter((each) => field(each, 'run') !== undefined).length);
    for (const run of runs) expect(run).not.toContain('${{');
  });

  it('pins each action by commit, the same as ci.yml and bundle.yml do', () => {
    const uses = lines.filter((line) => /\buses:/.test(line));
    expect(uses).toHaveLength(4);
    for (const line of uses) expect(line).toMatch(/^ {8}uses: [\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    const elsewhere = new Map<string, Set<string>>();
    for (const file of ['ci.yml', 'bundle.yml']) {
      for (const [action, pins] of pinsOf(file)) elsewhere.set(action, new Set([...(elsewhere.get(action) ?? []), ...pins]));
    }
    const ours = pinsOf(WORKFLOW_FILE);
    expect([...ours.keys()]).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'actions/download-artifact',
      'actions/upload-artifact',
    ]);
    for (const [action, pins] of ours) {
      expect(pins.size, action).toBe(1);
      expect(elsewhere.get(action)?.size, action).toBe(1);
      expect([...pins], action).toEqual([...(elsewhere.get(action) ?? [])]);
    }
  });

  it('installs the npm version that ci.yml installs, then installs from the lockfile', () => {
    const pin = (file: string): string[] => [...read(file).matchAll(/npm install -g npm@(\S+)/g)].map((m) => m[1] as string);
    expect(pin('ci.yml')).toHaveLength(1);
    expect(pin(WORKFLOW_FILE)).toEqual(pin('ci.yml'));
    expect(runText(WORKFLOW_FILE, 'Update npm')).toBe(`npm install -g npm@${pin('ci.yml')[0]} && npm --version`);
    expect(runText(WORKFLOW_FILE, 'Install dependencies')).toBe('npm ci');
  });

  it('downloads the base the base step found into the folder the step script reads', () => {
    expect(field(step('Find the history to build on'), 'id')).toBe('base');
    expect(sub(step('Find the history to build on'), 'env')).toEqual([
      'WEATHER_GH_AUTH: ${{ github.token }}',
      'BASE_RUN: ${{ inputs.base-run }}',
      'START_FRESH: ${{ inputs.start-fresh }}',
    ]);
    const download = sub(step('Download the history'), 'with');
    expect(download.filter((line) => !line.startsWith('github-'))).toEqual([
      'artifact-ids: ${{ steps.base.outputs.artifact-id }}',
      'run-id: ${{ steps.base.outputs.run-id }}',
      'path: ${{ runner.temp }}/base',
    ]);
    expect(download).toHaveLength(4);
  });

  it('runs the tested step script with the inputs through env', () => {
    const run = step('Check the due sources');
    expect(field(run, 'id')).toBe('run');
    expect(runText(WORKFLOW_FILE, 'Check the due sources')).toBe(`./${STEP_SCRIPT}`);
    expect(existsSync(join(ROOT, STEP_SCRIPT))).toBe(true);
    expect(statSync(join(ROOT, STEP_SCRIPT)).mode & 0o111).toBe(0o111);
    expect(sub(run, 'env')).toEqual([
      'BASE: ${{ steps.base.outputs.base }}',
      'BASE_DIR: ${{ runner.temp }}/base',
      'OUT_DIR: ${{ runner.temp }}/out',
      'PRODUCTS: ${{ inputs.products }}',
      'BASE_RUN: ${{ inputs.base-run }}',
    ]);
  });

  it('uploads the step script output folder as the one history artifact, kept 90 days', () => {
    expect(sub(step('Upload the history'), 'with')).toEqual([
      `name: ${ARTIFACT_NAME}`,
      'path: ${{ runner.temp }}/out/',
      'if-no-files-found: error',
      'overwrite: true',
      'retention-days: 90',
    ]);
  });
});

describe('the base step script, run as Actions runs it', () => {
  // A stub npm that logs each call's arguments joined by \x1f, then prints the three base lines or fails.
  const STUB = `#!/usr/bin/env bash
{ printf '%s\\x1f' "$@"; printf '\\n'; } >>"$STUB_LOG"
if [[ -n \${STUB_FAIL:-} ]]; then echo 'stub refused' >&2; exit 1; fi
printf 'base=found\\nartifact-id=11\\nrun-id=22\\n'
`;
  const BASE_LINES = 'base=found\nartifact-id=11\nrun-id=22\n';
  let dir: string;
  let n = 0;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'source-health-base-step-'));
    writeFileSync(join(dir, 'npm'), STUB);
    chmodSync(join(dir, 'npm'), 0o755);
    const script = runText(WORKFLOW_FILE, 'Find the history to build on');
    expect(script).toBeDefined();
    writeFileSync(join(dir, 'base-step.sh'), script ?? '');
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function runBase(inputs: { BASE_RUN: string; START_FRESH: string; STUB_FAIL?: string }): {
    status: number | null;
    calls: string[][];
    output: string;
  } {
    const work = join(dir, `run-${n++}`);
    const log = `${work}.log`;
    const output = `${work}.output`;
    writeFileSync(log, '');
    writeFileSync(output, '');
    const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', join(dir, 'base-step.sh')], {
      cwd: dir,
      env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, STUB_LOG: log, GITHUB_OUTPUT: output, WEATHER_GH_AUTH: 'x', ...inputs },
      encoding: 'utf8',
      timeout: 30_000,
    });
    const calls = readFileSync(log, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => line.split('\x1f').slice(0, -1));
    return { status: result.status, calls, output: readFileSync(output, 'utf8') };
  }

  const COMMAND = ['run', '--silent', 'sources:schedule', '--', 'base'];

  // A scheduled run has no inputs, so both arrive empty.
  it.each([
    ['no inputs', { BASE_RUN: '', START_FRESH: '' }, []],
    ['start-fresh false', { BASE_RUN: '', START_FRESH: 'false' }, []],
    ['start-fresh true', { BASE_RUN: '', START_FRESH: 'true' }, ['--start-fresh']],
    ['a base run', { BASE_RUN: '123', START_FRESH: 'false' }, ['--base-run', '123']],
    ['both inputs', { BASE_RUN: '123', START_FRESH: 'true' }, ['--base-run', '123', '--start-fresh']],
    ['a base run with spaces', { BASE_RUN: '1 2', START_FRESH: '' }, ['--base-run', '1 2']],
  ])('%s', (_label, inputs, flags) => {
    const { status, calls, output } = runBase(inputs);
    expect(calls).toEqual([[...COMMAND, ...flags]]);
    expect(status).toBe(0);
    expect(output).toBe(BASE_LINES);
  });

  it('fails, and writes no output, when the command fails', () => {
    const { status, calls, output } = runBase({ BASE_RUN: '', START_FRESH: '', STUB_FAIL: '1' });
    expect(calls).toEqual([COMMAND]);
    expect(status).not.toBe(0);
    expect(output).toBe('');
  });
});
