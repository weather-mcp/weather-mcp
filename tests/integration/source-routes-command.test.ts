import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BLOCKER = pathToFileURL(join(ROOT, 'tests/helpers/blockNetwork.mjs')).href;
const SCRIPT = join(ROOT, 'scripts/sources/routes.mjs');

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

// `--import tsx`, not the tsx CLI: the CLI opens its own socket to its child, which the blocker refuses (G264).
function run(args: string[], env: Record<string, string> = {}): Run {
  const home = mkdtempSync(join(tmpdir(), 'source-routes-'));
  try {
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--import', BLOCKER, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', HOME: home, ...env },
      timeout: 60_000,
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function otherStderr(stderr: string): string[] {
  return stderr.split('\n').filter(line => line !== '' && !line.startsWith('[ToolConfig]'));
}

const withoutTiming = (text: string): string =>
  text
    .split('\n')
    .filter(line => !line.startsWith('Selector time'))
    .join('\n');

const rowOf = (text: string, point: string, product: string): string[] => {
  const line = text.split('\n').find(entry => entry.startsWith(`  ${point} `) && entry.includes(` ${product} `));
  return (line ?? '').trim().split(/\s{2,}/);
};

describe('sources:routes', () => {
  it('exits 0, quiet on stderr, with one Selector time line', () => {
    const result = run([SCRIPT]);
    expect(result.status).toBe(0);
    expect(otherStderr(result.stderr)).toEqual([]);
    expect(result.stdout.split('\n').filter(line => line.startsWith('Selector time'))).toHaveLength(1);
  });

  it('gives the same bytes twice and under another time zone and language, but for the timing line', () => {
    const first = run([SCRIPT]);
    const second = run([SCRIPT], { TZ: 'Pacific/Kiritimati', LANG: 'tr_TR.UTF-8' });
    expect(withoutTiming(second.stdout)).toBe(withoutTiming(first.stdout));
    expect(first.stdout.split('\n').filter(line => line.startsWith('Selector time'))).toHaveLength(1);
    expect(second.stdout.split('\n').filter(line => line.startsWith('Selector time'))).toHaveLength(1);
  });

  it('prints the named rows', () => {
    const { stdout } = run([SCRIPT]);
    expect(rowOf(stdout, 'Banff', 'eccc-swob')).toEqual(['Banff', 'eccc-swob', 'needs-country', 'eligible']);
    expect(rowOf(stdout, 'Johor Bahru, south', 'nea-wbgt')).toEqual([
      'Johor Bahru, south',
      'nea-wbgt',
      'needs-country',
      'other-country',
    ]);
    expect(rowOf(stdout, 'Cologne', 'pegelonline')).toEqual(['Cologne', 'pegelonline', 'needs-country', 'eligible']);
    expect(rowOf(stdout, 'Denver', 'open-meteo-forecast')).toEqual(['Denver', 'open-meteo-forecast', 'global', 'global']);
  });

  it('refuses an argument with usage on stderr and exit 2', () => {
    const result = run([SCRIPT, '--format', 'json']);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(otherStderr(result.stderr)).toEqual(['Usage: npm run --silent sources:routes']);
  });

  it('refuses a connection under the blocker (control)', () => {
    const probe = "fetch('http://127.0.0.1:8099/').then(() => console.log('connected'), e => console.log(e.cause?.code ?? e.code));";
    const result = run(['--eval', probe]);
    expect(result.stdout.trim()).toBe('EBLOCKED');
    expect(otherStderr(result.stderr)).toEqual(['EBLOCKED connect attempt']);
  });

  it('names a script file that exists in package.json', () => {
    const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(scripts['sources:routes']).toBe('tsx scripts/sources/routes.mjs');
    const file = scripts['sources:routes']?.split(' ')[1];
    expect(file !== undefined && existsSync(join(ROOT, file))).toBe(true);
  });
});
