import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = join(ROOT, 'scripts/sources/scheduled-run.sh');
// The shell GitHub Actions gives a `run:` block on Linux.
const SHELL = ['--noprofile', '--norc', '-e', '-o', 'pipefail', SCRIPT];
const SEP = '\x1f';
const FAILURE = /^The scheduled run failed in the runner at the \w+ step, so it says nothing about the weather sources\.$/m;

/**
 * A stub `npm` that logs every call, one line per call, its arguments joined by \x1f. Its answers come from
 * STUB_* variables. With STUB_REAL_NPM set it forwards every call but `sources:check` to the real npm.
 */
const STUB = `#!/usr/bin/env bash
set -u
{ printf '%s\\x1f' "$@"; printf '\\n'; } >>"$STUB_LOG"
script="\${3:-}"
command="\${5:-}"
store=''
prev=''
for arg in "$@"; do
  if [[ $prev == --store ]]; then store="$arg"; fi
  prev="$arg"
done
if [[ $script == sources:check ]]; then
  if [[ -n \${STUB_CHECK_FILE:-} ]]; then cat "$STUB_CHECK_FILE"; else printf '%s' "\${STUB_CHECK_REPORT:-}"; fi
  exit "\${STUB_CHECK_CODE:-0}"
fi
if [[ -n \${STUB_REAL_NPM:-} ]]; then exec "$STUB_REAL_NPM" "$@"; fi
case "$script $command" in
  'sources:history init') printf '{"stub":"init"}\\n' >"$store"; exit "\${STUB_INIT_CODE:-0}" ;;
  'sources:schedule due') printf '%s' "\${STUB_DUE:-}"; exit "\${STUB_DUE_CODE:-0}" ;;
  'sources:history record')
    if [[ \${STUB_RECORD_CHANGES:-1} == 1 ]]; then printf 'recorded\\n' >>"$store"; fi
    printf 'No change.\\n'
    exit "\${STUB_RECORD_CODE:-0}" ;;
  'sources:schedule missed') printf '## Missed check windows\\n\\nNone.\\n'; exit 0 ;;
  'sources:history report') printf '# Weather source history\\n\\nStub report.\\n'; exit 0 ;;
esac
echo "stub npm: unexpected call" >&2
exit 99
`;

const REPORT = '{"reportVersion":1,"results":[]}\n';
const BASE_HISTORY = '{"stub":"base"}\n';

let dir: string;
let stubDir: string;
let n = 0;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'source-scheduled-run-'));
  stubDir = join(dir, 'bin');
  mkdirSync(stubDir);
  writeFileSync(join(stubDir, 'npm'), STUB);
  chmodSync(join(stubDir, 'npm'), 0o755);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Outcome {
  status: number | null;
  stdout: string;
  stderr: string;
  /** Each npm call as its argument list. */
  calls: string[][];
  output: string;
  summary: string;
  out: string;
  work: string;
}

interface Options {
  env?: Record<string, string>;
  /** Files of the downloaded artifact; when given, BASE defaults to found. */
  baseFiles?: Record<string, string>;
  cwd?: string;
  path?: string;
}

/** One run of the shipped script with a scratch HOME, a clean environment and the stub npm first on PATH. */
function run(options: Options = {}): Promise<Outcome> {
  const work = join(dir, `run-${n++}`);
  mkdirSync(work);
  const home = join(work, 'home');
  mkdirSync(home);
  const out = join(work, 'out');
  const log = join(work, 'npm.log');
  const output = join(work, 'github-output');
  const summary = join(work, 'summary.md');
  writeFileSync(log, '');
  writeFileSync(output, '');
  writeFileSync(summary, '');
  const env: Record<string, string> = {
    PATH: options.path ?? `${stubDir}:/usr/bin:/bin`,
    HOME: home,
    STUB_LOG: log,
    OUT_DIR: out,
    GITHUB_RUN_ID: '4242',
    GITHUB_OUTPUT: output,
    GITHUB_STEP_SUMMARY: summary,
    STUB_CHECK_REPORT: REPORT,
  };
  if (options.baseFiles !== undefined) {
    const base = join(work, 'base');
    mkdirSync(base);
    for (const [name, text] of Object.entries(options.baseFiles)) writeFileSync(join(base, name), text);
    env.BASE = 'found';
    env.BASE_DIR = base;
  }
  Object.assign(env, options.env ?? {});
  return new Promise<Outcome>((resolve, reject) => {
    const child = spawn('/bin/bash', SHELL, { cwd: options.cwd ?? work, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('close', status => {
      clearTimeout(timer);
      const calls = readFileSync(log, 'utf8')
        .split('\n')
        .filter(line => line !== '')
        .map(line => line.split(SEP).slice(0, -1));
      resolve({
        status,
        stdout,
        stderr,
        calls,
        output: readFileSync(output, 'utf8'),
        summary: readFileSync(summary, 'utf8'),
        out,
        work,
      });
    });
  });
}

/** The script and command of each call, e.g. `history record`. */
const kinds = (result: Outcome): string[] =>
  result.calls.map(call =>
    call[2] === 'sources:check' ? 'check' : `${(call[2] ?? '').replace('sources:', '')} ${call[4] ?? ''}`
  );
const callOf = (result: Outcome, kind: string): string[] => {
  const index = kinds(result).indexOf(kind);
  expect(index).toBeGreaterThanOrEqual(0);
  return result.calls[index] ?? [];
};
const read = (path: string): string => readFileSync(path, 'utf8');

const TWO_DUE = { STUB_DUE: 'open-meteo-forecast\npegelonline\n' };
const FULL = ['schedule due', 'check', 'history record', 'schedule missed', 'history report'];
const STUB_REPORT_TAIL = '## Missed check windows\n\nNone.\n\n# Weather source history\n\nStub report.\n';

describe('the scheduled run script', { timeout: 60_000 }, () => {
  it.each([0, 1])('a check that exits %i is recorded and uploaded', async code => {
    const result = await run({ baseFiles: { 'history.json': BASE_HISTORY }, env: { ...TWO_DUE, STUB_CHECK_CODE: `${code}` } });
    expect(result.status).toBe(0);
    expect(kinds(result)).toEqual(FULL);
    expect(callOf(result, 'check')).toEqual([
      'run', '--silent', 'sources:check', '--',
      '--product', 'open-meteo-forecast', '--product', 'pegelonline', '--format', 'json',
    ]);
    expect(read(join(result.out, 'check-report.json'))).toBe(REPORT);
    expect(read(join(result.out, 'history.json'))).toBe(`${BASE_HISTORY}recorded\n`);
    expect(result.output).toBe('upload=true\n');
    const report = read(join(result.out, 'report.md'));
    expect(report).toBe(`This run checked 2 products: open-meteo-forecast, pegelonline.\n\n${STUB_REPORT_TAIL}`);
    expect(result.summary).toBe(report);
    expect(result.stderr).not.toMatch(FAILURE);
  });

  it.each([
    ['check exit 2', { ...TWO_DUE, STUB_CHECK_CODE: '2' }, 'check'],
    ['check exit 1 with an empty report', { ...TWO_DUE, STUB_CHECK_CODE: '1', STUB_CHECK_REPORT: '' }, 'check'],
    ['record exit 2', { ...TWO_DUE, STUB_RECORD_CODE: '2' }, 'history record'],
    ['record exit 3', { ...TWO_DUE, STUB_RECORD_CODE: '3' }, 'history record'],
    ['due exit 3', { ...TWO_DUE, STUB_DUE_CODE: '3' }, 'schedule due'],
  ])('%s fails and writes no upload line', async (_name, env, last) => {
    const result = await run({ baseFiles: { 'history.json': BASE_HISTORY }, env });
    expect(result.status).not.toBe(0);
    // The call log proves the stub answered, and that the run stopped at that call.
    expect(kinds(result).at(-1)).toBe(last);
    expect(result.output).toBe('');
    expect(result.stderr).toMatch(FAILURE);
    expect(result.summary).toMatch(FAILURE);
    expect(existsSync(join(result.out, 'report.md'))).toBe(false);
  });

  it('records the bare run ID, with no attempt number', async () => {
    const result = await run({
      baseFiles: { 'history.json': BASE_HISTORY },
      env: { ...TWO_DUE, GITHUB_RUN_ATTEMPT: '2' },
    });
    expect(result.status).toBe(0);
    const record = callOf(result, 'history record');
    expect(record.slice(4)).toEqual([
      'record',
      '--store', join(result.out, 'history.json'),
      '--report', join(result.out, 'check-report.json'),
      '--runner', 'github-actions',
      '--run-id', '4242',
    ]);
  });

  it('nothing due: no check, no record, and no upload', async () => {
    const result = await run({ baseFiles: { 'history.json': BASE_HISTORY, 'check-report.json': REPORT } });
    expect(result.status).toBe(0);
    expect(kinds(result)).toEqual(['schedule due', 'schedule missed', 'history report']);
    expect(callOf(result, 'schedule due').slice(4)).toEqual(['due', '--store', join(result.out, 'history.json')]);
    expect(result.output).toBe('upload=false\n');
    expect(existsSync(join(result.out, 'check-report.json'))).toBe(false);
    const report = read(join(result.out, 'report.md'));
    expect(report).toBe(`No product was due, so this run checked no source.\n\n${STUB_REPORT_TAIL}`);
    expect(result.summary).toBe(report);
  });

  it('nothing due with a base run: uploads, and carries no old check report', async () => {
    const result = await run({
      baseFiles: { 'history.json': BASE_HISTORY, 'check-report.json': REPORT },
      env: { BASE_RUN: '1234' },
    });
    expect(result.status).toBe(0);
    expect(kinds(result)).toEqual(['schedule due', 'schedule missed', 'history report']);
    expect(result.output).toBe('upload=true\n');
    expect(existsSync(join(result.out, 'check-report.json'))).toBe(false);
    expect(read(join(result.out, 'history.json'))).toBe(BASE_HISTORY);
    expect(read(join(result.out, 'report.md'))).toBe(
      'No product was due, so this run checked no source.\n\n' +
        'This run builds on the history of run 1234, not on the newest history.\n\n' +
        STUB_REPORT_TAIL
    );
  });

  it('a record that changes nothing is not uploaded', async () => {
    const result = await run({
      baseFiles: { 'history.json': BASE_HISTORY },
      env: { ...TWO_DUE, STUB_RECORD_CHANGES: '0' },
    });
    expect(result.status).toBe(0);
    expect(kinds(result)).toEqual(FULL);
    expect(result.output).toBe('upload=false\n');
  });

  it('a run ID already in the history says so and does not upload', async () => {
    const result = await run({
      baseFiles: { 'history.json': BASE_HISTORY },
      env: { ...TWO_DUE, STUB_RECORD_CHANGES: '0' },
    });
    expect(result.status).toBe(0);
    expect(result.output).toBe('upload=false\n');
    expect(read(join(result.out, 'report.md'))).toBe(
      'This run checked 2 products: open-meteo-forecast, pegelonline. ' +
        'This run ID is already in the history, so the new results are not recorded. ' +
        `The report below is the earlier history.\n\n${STUB_REPORT_TAIL}`
    );
  });

  it('a new run ID does not say it is already recorded', async () => {
    const result = await run({ baseFiles: { 'history.json': BASE_HISTORY }, env: TWO_DUE });
    expect(read(join(result.out, 'report.md'))).not.toContain('already in the history');
  });

  it.each([
    ['first', 'This is the first run. The history starts with it.'],
    ['fresh', 'This run starts a new history. Earlier history is not carried over.'],
  ])('BASE=%s makes a new history and says so', async (base, line) => {
    const result = await run({ env: { BASE: base, STUB_DUE: 'pegelonline\n' } });
    expect(result.status).toBe(0);
    expect(kinds(result)).toEqual(['history init', ...FULL]);
    expect(callOf(result, 'history init').slice(4)).toEqual(['init', '--store', join(result.out, 'history.json')]);
    expect(result.output).toBe('upload=true\n');
    expect(read(join(result.out, 'report.md'))).toBe(
      `This run checked 1 product: pegelonline.\n\n${line}\n\n${STUB_REPORT_TAIL}`
    );
  });

  it('passes PRODUCTS to due as one argument, and runs none of it', async () => {
    const products = 'a b; touch x';
    const result = await run({ baseFiles: { 'history.json': BASE_HISTORY }, env: { PRODUCTS: products } });
    expect(result.status).toBe(0);
    expect(callOf(result, 'schedule due').slice(4)).toEqual([
      'due', '--store', join(result.out, 'history.json'), '--products', products,
    ]);
    expect(existsSync(join(result.work, 'x'))).toBe(false);
    expect(existsSync(join(ROOT, 'x'))).toBe(false);
  });

  it.each([
    ['an unknown BASE', { BASE: 'latest' }, false],
    ['found with no history.json', {}, true],
    ['a run ID that is not a number', { GITHUB_RUN_ID: '42; echo' }, false],
  ])('%s fails before any npm call', async (_name, env, emptyBase) => {
    const result = await run({ baseFiles: emptyBase ? {} : { 'history.json': BASE_HISTORY }, env });
    expect(result.status).not.toBe(0);
    expect(result.calls).toEqual([]);
    expect(result.output).toBe('');
    expect(result.stderr).toMatch(FAILURE);
  });

  it('refuses an OUT_DIR that is not empty', async () => {
    const out = join(dir, 'busy-out');
    mkdirSync(out);
    writeFileSync(join(out, 'left.txt'), 'old');
    const result = await run({ baseFiles: { 'history.json': BASE_HISTORY }, env: { OUT_DIR: out } });
    expect(result.status).not.toBe(0);
    expect(result.calls).toEqual([]);
    expect(result.output).toBe('');
  });

  it('fits the real history and schedule commands, with only the check faked', async () => {
    const realNpm = spawnSync('/bin/sh', ['-c', 'command -v npm'], { encoding: 'utf8' }).stdout.trim();
    expect(statSync(realNpm).isFile()).toBe(true);
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    const reportFile = join(dir, 'real-report.json');
    writeFileSync(
      reportFile,
      `{"reportVersion":1,"revision":null,"startedAt":"${startedAt}","elapsedMs":1500,"results":[` +
        '{"product":"open-meteo-forecast","probe":"open-meteo-forecast","probeVersion":1,"scope":"point",' +
        `"outcome":"healthy","reason":"ok","elapsedMs":1400,"checkedAt":"${startedAt}"}]}\n`
    );
    const result = await run({
      cwd: ROOT,
      path: `${stubDir}:${dirname(process.execPath)}:/usr/bin:/bin`,
      env: { BASE: 'first', STUB_REAL_NPM: realNpm, STUB_CHECK_FILE: reportFile },
    });
    expect(result.stderr).not.toMatch(FAILURE);
    expect(result.status).toBe(0);
    expect(kinds(result)).toEqual(['history init', ...FULL]);
    const products = callOf(result, 'check')
      .slice(4)
      .filter((_arg, i, all) => all[i - 1] === '--product');
    expect(products).toHaveLength(10);
    expect(products).toContain('open-meteo-forecast');
    const history = JSON.parse(read(join(result.out, 'history.json'))) as {
      runs: { id: string; runner: string; startedAt: string }[];
    };
    expect(history.runs.map(one => [one.id, one.runner, one.startedAt])).toEqual([
      ['4242', 'github-actions', startedAt],
    ]);
    expect(result.output).toBe('upload=true\n');
    const report = read(join(result.out, 'report.md'));
    expect(report.startsWith(
      `This run checked 10 products: ${products.join(', ')}.\n\n` +
        'This is the first run. The history starts with it.\n\n' +
        '## Missed check windows\n\nNone.\n\n# Weather source history\n'
    )).toBe(true);
    expect(result.summary).toBe(report);
  }, 60_000);

  it('the shipped file is executable', () => {
    expect(statSync(SCRIPT).mode & 0o111).toBe(0o111);
  });
});
