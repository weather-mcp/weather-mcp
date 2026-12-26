import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BLOCKER = pathToFileURL(join(ROOT, 'tests/helpers/blockNetwork.mjs')).href;
const COMMANDS = ['validate', 'coverage'] as const;

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

// `--import tsx`, not the tsx CLI: the CLI opens its own socket to its child, which the blocker refuses.
function run(args: string[], env: Record<string, string> = {}): Run {
  const home = mkdtempSync(join(tmpdir(), 'source-commands-'));
  try {
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--import', BLOCKER, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      // Nothing from the developer's shell: ENABLED_TOOLS and CACHE_* would change the result.
      env: { PATH: process.env.PATH ?? '', HOME: home, ...env },
      timeout: 60_000,
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const script = (name: string, ...rest: string[]): string[] => [join(ROOT, `scripts/sources/${name}.mjs`), ...rest];

// Importing the tool list prints one `[ToolConfig]` line. Anything else on stderr is a fault.
function otherStderr(stderr: string): string[] {
  return stderr.split('\n').filter(line => line !== '' && !line.startsWith('[ToolConfig]'));
}

describe('the source commands', () => {
  it.each(COMMANDS)('%s exits 0 with a quiet stderr', name => {
    const result = run(script(name));
    expect(result.status).toBe(0);
    expect(otherStderr(result.stderr)).toEqual([]);
    expect(result.stdout.length).toBeGreaterThan(0);
  });

  it('validate prints ok and the counts', () => {
    expect(run(script('validate')).stdout).toBe(
      [
        'ok',
        'Products: 10 approved, 0 held, 0 retired',
        'Service files with a partial definition: 3',
        'Service files with no definition: 37',
        'National warning feeds with no definition: 25',
        '',
      ].join('\n')
    );
  });

  it.each(COMMANDS)('%s gives the same bytes twice, and under another time zone and language', name => {
    const first = run(script(name));
    expect(run(script(name)).stdout).toBe(first.stdout);
    expect(run(script(name), { TZ: 'Pacific/Kiritimati', LANG: 'tr_TR.UTF-8' }).stdout).toBe(first.stdout);
  });

  it('coverage prints JSON that parses and names its limit', () => {
    const result = run(script('coverage', '--format', 'json'));
    expect(result.status).toBe(0);
    const report = JSON.parse(result.stdout) as { schemaVersion: number; note: string; rows: unknown[] };
    expect(report.schemaVersion).toBe(1);
    expect(report.note).toContain('not the full coverage');
    expect(report.rows.length).toBeGreaterThan(0);
  });

  it('coverage refuses a bad argument with usage on stderr and exit 2', () => {
    const result = run(script('coverage', '--format', 'xml'));
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(otherStderr(result.stderr)).toEqual(['Usage: npm run --silent sources:coverage -- [--format json|text]']);
  });

  it('refuses a connection under the blocker (control)', () => {
    // Port 8099, not 9: fetch refuses port 9 before it opens a socket.
    const probe = "fetch('http://127.0.0.1:8099/').then(() => console.log('connected'), e => console.log(e.cause?.code ?? e.code));";
    const result = run(['--eval', probe]);
    expect(result.stdout.trim()).toBe('EBLOCKED');
    expect(otherStderr(result.stderr)).toEqual(['EBLOCKED connect attempt']);
  });

  it('names script files that exist in package.json', () => {
    const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(scripts['sources:validate']).toBe('tsx scripts/sources/validate.mjs');
    expect(scripts['sources:coverage']).toBe('tsx scripts/sources/coverage.mjs');
    for (const name of ['sources:validate', 'sources:coverage']) {
      const file = scripts[name]?.split(' ')[1];
      expect(file !== undefined && existsSync(join(ROOT, file))).toBe(true);
    }
  });
});
