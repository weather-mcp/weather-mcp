import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SOURCE_REGISTRY } from '../../src/sources/products.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BLOCKER = pathToFileURL(join(ROOT, 'tests/helpers/blockNetwork.mjs')).href;
const SCHEDULE = join(ROOT, 'scripts/sources/schedule.mjs');
const HISTORY = join(ROOT, 'scripts/sources/history.mjs');
// `--import tsx`, not the tsx CLI: the CLI opens its own socket to its child, which the blocker refuses (G264).
const PRELOAD = ['--import', 'tsx', '--import', BLOCKER];

// Dummy runner values. Port 8099, not 9: fetch refuses port 9 before it opens a socket.
const RUNNER = {
  GITHUB_REPOSITORY: 'weather-mcp/weather-mcp',
  GITHUB_API_URL: 'http://127.0.0.1:8099',
  GITHUB_RUN_ATTEMPT: '1',
  WEATHER_GH_AUTH: 'dummy-value',
};

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

const blocked = (stderr: string): string[] => stderr.split('\n').filter(line => line.startsWith('EBLOCKED'));

/** One child at a time, with a scratch HOME and a clean environment plus the runner values. */
function spawnNode(args: string[]): Promise<Run> {
  const home = mkdtempSync(join(tmpdir(), 'source-schedule-home-'));
  return new Promise<Run>((resolve, reject) => {
    const child = spawn(process.execPath, [...PRELOAD, ...args], {
      cwd: ROOT,
      env: { PATH: process.env.PATH ?? '', HOME: home, ...RUNNER },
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
      resolve({ status, stdout, stderr });
    });
  });
}

const APPROVED = SOURCE_REGISTRY.products
  .filter(product => product.approval.state === 'approved' && 'id' in product.probe)
  .map(product => product.id);

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'source-schedule-it-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the source schedule command', { timeout: 60_000 }, () => {
  it('due on a new history prints the eleven IDs and nothing else, with no connection', async () => {
    const store = join(dir, 'history.json');
    expect((await spawnNode([HISTORY, 'init', '--store', store])).status).toBe(0);
    const result = await spawnNode([SCHEDULE, 'due', '--store', store]);
    expect(result.status).toBe(0);
    expect(APPROVED).toHaveLength(11);
    expect(result.stdout).toBe(APPROVED.map(id => `${id}\n`).join(''));
    expect(blocked(result.stderr)).toEqual([]);
  });

  it('base --start-fresh answers with the network blocked, and makes no connection', async () => {
    const result = await spawnNode([SCHEDULE, 'base', '--start-fresh']);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('base=fresh\n');
    expect(blocked(result.stderr)).toEqual([]);
  });

  it('base alone tries the network, exits 1, and prints nothing on stdout', async () => {
    const result = await spawnNode([SCHEDULE, 'base']);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    // The blocker's mark proves the command reached the network seam, and did not stop earlier.
    expect(blocked(result.stderr)).toEqual(['EBLOCKED connect attempt']);
    expect(result.stderr).toContain('Could not read the history artifacts.');
    expect(result.stderr).not.toContain('dummy-value');
  });

  it('names a script file that exists in package.json', () => {
    const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts['sources:schedule']).toBe('tsx scripts/sources/schedule.mjs');
    expect(existsSync(SCHEDULE)).toBe(true);
  });
});
