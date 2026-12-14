import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BLOCKER = pathToFileURL(join(ROOT, 'tests/helpers/blockNetwork.mjs')).href;
const SCRIPT = join(ROOT, 'scripts/sources/check.mjs');

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

// `--import tsx`, not the tsx CLI: the CLI opens its own socket to its child, which the blocker refuses.
function run(...args: string[]): Run {
  const home = mkdtempSync(join(tmpdir(), 'source-check-'));
  try {
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--import', BLOCKER, SCRIPT, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', HOME: home },
      timeout: 60_000,
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

// Importing the tool list prints one `[ToolConfig]` line. Anything else on stderr is a fault.
function otherStderr(stderr: string): string[] {
  return stderr.split('\n').filter(line => line !== '' && !line.startsWith('[ToolConfig]'));
}

/** Null in a copy with no `.git`, such as an unpacked archive. */
function headCommit(): string | null {
  if (!existsSync(join(ROOT, '.git'))) return null;
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
}

const blocked = (stderr: string): string[] => stderr.split('\n').filter(line => line.startsWith('EBLOCKED'));

describe('the source check command', () => {
  it('reports a blocked network as unverified, in JSON, with exit 1', () => {
    const result = run('--product', 'open-meteo-forecast', '--format', 'json');
    expect(result.status).toBe(1);
    const report = JSON.parse(result.stdout) as {
      revision: string | null;
      results: { product: string; outcome: string; reason: string }[];
    };
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      product: 'open-meteo-forecast',
      outcome: 'unverified',
      reason: 'no-host-answered',
    });
    expect(report.revision).toBe(headCommit());
    // The blocker's line proves that the probe tried.
    expect(blocked(result.stderr).length).toBeGreaterThan(0);
  });

  it('the text form holds the repeat command', () => {
    const result = run('--product', 'open-meteo-forecast');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('open-meteo-forecast');
    expect(result.stdout).toContain('sources:check');
    expect(result.stdout).toContain('--product open-meteo-forecast');
  });

  it.each([
    ['an unknown product', ['--product', 'no-such-product']],
    ['a missing value', ['--product']],
    ['a bad format', ['--format', 'xml']],
  ])('refuses %s with exit 2, an empty stdout and no request', (_name, args) => {
    const result = run(...args);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(otherStderr(result.stderr).length).toBeGreaterThan(0);
    expect(blocked(result.stderr)).toEqual([]);
  });

  it('names a script file that exists in package.json', () => {
    const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(scripts['sources:check']).toBe('tsx scripts/sources/check.mjs');
    expect(existsSync(join(ROOT, 'scripts/sources/check.mjs'))).toBe(true);
  });
});
