import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Runs scripts/pack-mcpb.sh for real, from a copy of the files it needs in a temporary
 * folder (never the repo's own dist/, G79). A stub `npm` first on PATH logs every call and
 * exits 1: that keeps the test offline, and the call count is the positive control (G60).
 */

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..');

const created: string[] = [];
let stubDir = '';
let version = '';

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
}

beforeAll(() => {
  stubDir = tempDir('mcpb-stub-');
  const stub = join(stubDir, 'npm');
  writeFileSync(stub, '#!/bin/sh\necho "$*" >> "$NPM_CALL_LOG"\nexit 1\n');
  chmodSync(stub, 0o755);
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as { version: string };
  version = pkg.version;
});

afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

interface Tree {
  root: string;
  log: string;
}

/** A minimal checkout: the script, package.json and an empty tools/mcpb. */
function makeTree(withDist: boolean): Tree {
  const root = tempDir('mcpb-tree-');
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'tools/mcpb'), { recursive: true });
  copyFileSync(join(REPO, 'scripts/pack-mcpb.sh'), join(root, 'scripts/pack-mcpb.sh'));
  copyFileSync(join(REPO, 'package.json'), join(root, 'package.json'));
  if (withDist) {
    mkdirSync(join(root, 'dist'));
    writeFileSync(join(root, 'dist/index.js'), '// placeholder\n');
  }
  const log = join(tempDir('mcpb-log-'), 'npm-calls.log');
  writeFileSync(log, '');
  return { root, log };
}

function run(tree: Tree, args: string[], cwd: string = tree.root) {
  const result = spawnSync('bash', [join(tree.root, 'scripts/pack-mcpb.sh'), ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${stubDir}${delimiter}${process.env.PATH ?? ''}`,
      NPM_CALL_LOG: tree.log,
    },
  });
  const calls = readFileSync(tree.log, 'utf8').split('\n').filter((line) => line !== '').length;
  return { status: result.status, stderr: result.stderr, calls };
}

describe('pack-mcpb.sh refusals (exit 2, no npm call)', () => {
  const rows: Array<{ name: string; args: string[]; message: RegExp }> = [
    { name: 'two outputs', args: ['a.mcpb', 'b.mcpb'], message: /usage/ },
    { name: 'an output without .mcpb', args: ['out.zip'], message: /not a \.mcpb output path/ },
    { name: '--tag with no value', args: ['--tag'], message: /--tag needs a value/ },
    { name: 'a tag for another version', args: ['--tag', 'v0.0.0'], message: /is not v/ },
    { name: 'an empty tag', args: ['--tag', ''], message: /is not v/ },
    { name: 'the version without v', args: ['--tag', '__VERSION__'], message: /is not v/ },
  ];

  for (const row of rows) {
    it(`refuses ${row.name}`, () => {
      const tree = makeTree(true);
      const args = row.args.map((a) => (a === '__VERSION__' ? version : a));
      const result = run(tree, args);
      expect(result.status).toBe(2);
      expect(result.stderr).toMatch(row.message);
      expect(result.calls).toBe(0);
    });
  }

  it('refuses a missing dist/index.js', () => {
    const tree = makeTree(false);
    const result = run(tree, ['--tag', `v${version}`]);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/dist\/index\.js is missing/);
    expect(result.calls).toBe(0);
  });
});

describe('pack-mcpb.sh output path', () => {
  it('refuses a symlink to a real file and leaves both untouched', () => {
    const tree = makeTree(true);
    const target = join(tree.root, 'real.txt');
    writeFileSync(target, 'keep me');
    symlinkSync(target, join(tree.root, 'x.mcpb'));
    const result = run(tree, ['x.mcpb']);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/not a regular file/);
    expect(result.calls).toBe(0);
    expect(lstatSync(join(tree.root, 'x.mcpb')).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('keep me');
  });

  it('refuses a dangling symlink and does not create its target', () => {
    const tree = makeTree(true);
    const target = join(tree.root, 'absent.bin');
    symlinkSync(target, join(tree.root, 'x.mcpb'));
    const result = run(tree, ['x.mcpb']);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/not a regular file/);
    expect(result.calls).toBe(0);
    expect(lstatSync(join(tree.root, 'x.mcpb')).isSymbolicLink()).toBe(true);
    expect(existsSync(target)).toBe(false);
  });

  it('refuses a directory named x.mcpb and leaves it empty', () => {
    const tree = makeTree(true);
    mkdirSync(join(tree.root, 'x.mcpb'));
    const result = run(tree, ['x.mcpb']);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/not a regular file/);
    expect(result.calls).toBe(0);
    expect(lstatSync(join(tree.root, 'x.mcpb')).isDirectory()).toBe(true);
    expect(readdirSync(join(tree.root, 'x.mcpb'))).toEqual([]);
  });

  it('refuses the default output when it is a symlink', () => {
    const tree = makeTree(true);
    symlinkSync(join(tree.root, 'absent.bin'), join(tree.root, 'weather-mcp.mcpb'));
    const result = run(tree, []);
    expect(result.status).toBe(2);
    expect(result.calls).toBe(0);
  });
});

describe('pack-mcpb.sh reaches npm (positive control)', () => {
  it('with the right tag and a placeholder dist, calls the stub npm once and exits 1', () => {
    const tree = makeTree(true);
    const result = run(tree, ['--tag', `v${version}`]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/installing the packer failed/);
    expect(result.calls).toBe(1);
    expect(readFileSync(tree.log, 'utf8')).toMatch(/^ci --ignore-scripts/);
  });

  it('resolves a relative output against the caller, not the checkout', () => {
    const tree = makeTree(true);
    const caller = tempDir('mcpb-caller-');
    symlinkSync(join(caller, 'absent.bin'), join(caller, 'x.mcpb'));
    // The link is beside the caller, so a refusal proves the path was read from there.
    const result = run(tree, ['x.mcpb'], caller);
    expect(result.status).toBe(2);
    expect(result.calls).toBe(0);
  });
});
