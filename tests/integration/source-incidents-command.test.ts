/** `sources:incidents` as a child process. Every socket connect fails and leaves an `EBLOCKED` line. */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { EMPTY_PRACTICE } from '../../scripts/sources/incidents/practice.js';
import { COMMIT, at, historyOf, outage, reportOf } from '../helpers/sourceHistories.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BLOCKER = pathToFileURL(join(ROOT, 'tests/helpers/blockNetwork.mjs')).href;
const SCRIPT = join(ROOT, 'scripts/sources/incidents.mjs');
const COMMAND = pathToFileURL(join(ROOT, 'scripts/sources/incidents/command.ts')).href;
// `--import tsx`, not the tsx CLI: the CLI opens its own socket to its child, which the blocker refuses (G264).
const PRELOAD = ['--import', 'tsx', '--import', BLOCKER];
const SENTINEL = 'https://example.invalid/Springfield';
const ID = `pegelonline@${at(0)}`;

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

const blocked = ({ stderr }: Run): number => stderr.split('\n').filter(line => line.startsWith('EBLOCKED')).length;

let dir: string;
let store: string;
let practice: string;

function spawnNode(args: readonly string[]): Promise<Run> {
  const home = mkdtempSync(join(tmpdir(), 'source-incidents-home-'));
  return new Promise<Run>((resolve, reject) => {
    const child = spawn(process.execPath, [...PRELOAD, ...args], {
      cwd: ROOT,
      env: { PATH: process.env.PATH ?? '', HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('close', status => {
      clearTimeout(timer);
      rmSync(home, { recursive: true, force: true });
      // Importing the tool list prints one `[ToolConfig]` line. Anything else on stderr is the command's.
      resolve({ status, stdout, stderr: stderr.replace(/^\[ToolConfig\].*\n/m, '') });
    });
  });
}

const incidents = (...args: string[]): Promise<Run> => spawnNode([SCRIPT, ...args]);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'source-incidents-'));
  store = join(dir, 'history.json');
  practice = join(dir, 'practice.json');
  writeFileSync(store, JSON.stringify(historyOf(outage())));
  writeFileSync(practice, EMPTY_PRACTICE);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The bytes and the time of the history, which no command may change. */
const storeState = (): unknown => [readFileSync(store, 'utf8'), statSync(store).mtimeMs];

describe('sources:incidents preview', () => {
  it('makes no connection and leaves the history alone', async () => {
    const before = storeState();
    const run = await incidents('preview', '--store', store);
    expect(run).toMatchObject({ status: 0, stderr: '' });
    expect(run.stdout).toMatch(/^## open a new issue\n\nWeather source problem: pegelonline\n/);
    expect(run.stdout.endsWith('\n\nNothing was sent.\n')).toBe(true);
    expect(storeState()).toEqual(before);
    expect(readdirSync(dir).sort()).toEqual(['history.json', 'practice.json']);
  }, 60_000);

  it('with --practice changes that file only, and once', async () => {
    const before = storeState();
    expect((await incidents('preview', '--store', store, '--practice', practice)).status).toBe(0);
    const bytes = readFileSync(practice, 'utf8');
    expect(bytes).toContain(ID);
    const again = await incidents('preview', '--store', store, '--practice', practice);
    expect(again).toEqual({ status: 0, stdout: 'Nothing to change.\n\nNothing was sent.\n', stderr: '' });
    expect(readFileSync(practice, 'utf8')).toBe(bytes);
    expect(storeState()).toEqual(before);
    expect(readdirSync(dir).sort()).toEqual(['history.json', 'practice.json']);
  }, 60_000);

  it('refuses the history as its own practice file', async () => {
    const before = storeState();
    const run = await incidents('preview', '--store', store, '--practice', store);
    expect(run).toEqual({ status: 3, stdout: '', stderr: `The file ${store} is not a practice file.\n` });
    expect(storeState()).toEqual(before);
    expect(readdirSync(dir).sort()).toEqual(['history.json', 'practice.json']);
  }, 60_000);

  it.each([
    ['history', 3],
    ['second report', 2],
    ['practice file', 3],
  ] as const)('hostile text in the %s is refused and never printed', async (which, status) => {
    const second = join(dir, 'second.json');
    writeFileSync(second, JSON.stringify({ ...reportOf({ hours: 25, checks: { pegelonline: 'ok' } }), revision: SENTINEL }));
    if (which === 'history') writeFileSync(store, JSON.stringify({ ...historyOf(outage()), runs: [{ id: SENTINEL }] }));
    if (which === 'practice file') {
      writeFileSync(practice, EMPTY_PRACTICE.replace('[]', JSON.stringify([{ number: 1, incident: SENTINEL }])));
    }
    const extra = which === 'second report' ? ['--second', second] : ['--practice', practice];
    const run = await incidents('preview', '--store', store, ...extra);
    expect(run).toMatchObject({ status, stdout: '' });
    expect(run.stderr).toMatch(/is damaged/);
    expect(run.stderr).not.toContain('example.invalid');
  }, 60_000);
});

describe('sources:incidents replay', () => {
  it.each([
    ['a URL as the incident', SENTINEL],
    // The invented commit of the history is never the commit of this checkout.
    ['a failure on another commit', ID],
  ])('refuses %s, and asks nothing', async (_case, incident) => {
    const before = storeState();
    const run = await incidents('replay', '--store', store, '--incident', incident);
    expect(run).toMatchObject({ status: 2, stdout: '' });
    expect(run.stderr).toMatch(/ Nothing was asked\.\n$/);
    expect(run.stderr).not.toContain('example.invalid');
    expect(blocked(run)).toBe(0);
    expect(storeState()).toEqual(before);
  }, 60_000);

  it('one that is allowed asks the source, with the real services', async () => {
    const before = storeState();
    // The commit and the clock are the only invented parts, to fit the invented history.
    const code =
      `const { registryDeps, runIncidents } = await import(${JSON.stringify(COMMAND)});` +
      `const deps = registryDeps(); const start = ${Date.parse(at(25))} - Date.now();` +
      `const probe = { ...deps.probe, now: () => Date.now() + start };` +
      `const run = await runIncidents(process.argv.slice(1), { ...deps, probe, readRevision: () => '${COMMIT}' });` +
      'process.stdout.write(run.stdout); process.stderr.write(run.stderr); process.exitCode = run.exitCode;';
    const run = await spawnNode(['--input-type=module', '-e', code, '--', 'replay', '--store', store, '--incident', ID]);
    expect(run.status).toBe(0);
    expect(blocked(run)).toBeGreaterThanOrEqual(1);
    expect(run.stdout.split('\n')[0]).toBe(`${ID}: unverified`);
    expect(storeState()).toEqual(before);
  }, 60_000);
});

describe('the package script', () => {
  it('runs the entry', () => {
    const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(scripts['sources:incidents']).toBe('tsx scripts/sources/incidents.mjs');
  });
});
