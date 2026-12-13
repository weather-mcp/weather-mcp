/**
 * The release workflow for the Claude Desktop bundle (.github/workflows/bundle.yml), read as text:
 * the root install has no YAML parser. Also holds the pins that all three workflows share.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/** A workflow's lines, without comment lines. A trailing comment on a code line stays. */
function workflowLines(file: string): string[] {
  const text = readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8');
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => !/^\s*#/.test(line));
}

/** Cuts a workflow into the block above `jobs:` and one block per job, by indentation. */
function cutJobs(lines: string[]): { top: string; jobs: Map<string, string> } {
  const start = lines.indexOf('jobs:');
  expect(start).toBeGreaterThan(0);
  const jobs = new Map<string, string>();
  let name = '';
  for (const line of lines.slice(start + 1)) {
    // Anything back at the margin after `jobs:` would be missed by every check below.
    expect(line).not.toMatch(/^\S/);
    const header = /^ {2}([\w-]+):\s*$/.exec(line);
    if (header) {
      name = header[1];
      jobs.set(name, '');
    } else {
      jobs.set(name, `${jobs.get(name) ?? ''}${line}\n`);
    }
  }
  return { top: lines.slice(0, start).join('\n'), jobs };
}

/** The text of every `run:`, block scalars included. */
function runTexts(block: string): string[] {
  const lines = block.split('\n');
  const runs: string[] = [];
  lines.forEach((line, at) => {
    const key = /^(\s*(?:- )?)run:(.*)$/.exec(line);
    if (!key) return;
    const text = [key[2].trim()];
    for (const next of lines.slice(at + 1)) {
      if (next.trim() !== '' && next.search(/\S/) <= key[1].length) break;
      text.push(next.trim());
    }
    runs.push(text.join('\n').trim());
  });
  return runs;
}

const lines = workflowLines('bundle.yml');
const all = lines.join('\n');
const { top, jobs } = cutJobs(lines);
const build = jobs.get('build') ?? '';
const attach = jobs.get('attach') ?? '';

/** The actions a job uses, in order, without their pins. */
const actions = (job: string): string[] => [...job.matchAll(/\buses: ([\w./-]+)@/g)].map((m) => m[1]);

const count = (text: string, part: string): number => text.split(part).length - 1;

describe('bundle.yml', () => {
  it('has exactly the jobs build and attach', () => {
    expect([...jobs.keys()]).toEqual(['build', 'attach']);
    expect(build).toContain('steps:');
    expect(attach).toContain('steps:');
  });

  it('runs on a published release, or by hand for a named tag', () => {
    expect(top).toMatch(/^ {2}release:\n {4}types: \[published\]$/m);
    expect(top).toMatch(/^ {2}workflow_dispatch:\n {4}inputs:\n {6}tag:\n(?: {8}.*\n)* {8}required: true$/m);
    expect(top).toContain('  TAG: ${{ github.event.release.tag_name || inputs.tag }}');
  });

  it('lets only attach write, and only to contents', () => {
    expect(top).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(count(all, 'permissions:')).toBe(2);
    expect(count(all, 'contents: write')).toBe(1);
    expect(attach).toMatch(/^ {4}permissions:\n {6}contents: write\b/m);
    expect(all.match(/: *write\b/g)).toHaveLength(1);
    expect(all).not.toMatch(/id-token|packages:|write-all/);
  });

  it('gives the job token to the upload step alone', () => {
    expect(all.match(/secrets\.|github\.token/g)).toEqual(['secrets.']);
    expect(attach).toMatch(/^ {8}env:\n {10}GH_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}\n {8}run: gh release upload /m);
    expect(build).toContain('persist-credentials: false');
  });

  it('runs one gh command in attach and nothing from npm or the repository', () => {
    expect(runTexts(attach)).toEqual([
      'gh release upload "$TAG" weather-mcp.mcpb --clobber --repo "$GITHUB_REPOSITORY"',
    ]);
    for (const word of ['npm', 'npx', 'node ', 'scripts/', 'checkout', 'setup-node']) {
      expect(attach, word).not.toContain(word);
    }
    expect(actions(attach)).toEqual(['actions/download-artifact']);
  });

  it('puts no expression inside a script', () => {
    const runs = [...runTexts(build), ...runTexts(attach)];
    expect(runs).toHaveLength(count(all, 'run: '));
    expect(runs.length).toBeGreaterThan(1);
    for (const run of runs) expect(run).not.toContain('${{');
  });

  it('builds the tag, then packs, smokes, uploads and attaches, in that order', () => {
    expect(build).toContain('ref: refs/tags/${{ env.TAG }}');
    const order = [
      'run: npm run build',
      'run: ./scripts/pack-mcpb.sh --tag "$TAG" "$RUNNER_TEMP/weather-mcp.mcpb"',
      'run: ./scripts/smoke-mcpb.sh "$RUNNER_TEMP/weather-mcp.mcpb"',
      'uses: actions/upload-artifact@',
    ].map((step) => build.indexOf(step));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(attach).toMatch(/^ {4}needs: build$/m);
    expect(actions(build)).toEqual(['actions/checkout', 'actions/setup-node', 'actions/upload-artifact']);
    // A step that can be skipped or ignored would let an unchecked file through.
    expect(all).not.toMatch(/\bif:|continue-on-error:/);
    const artifact = (job: string): string | undefined => /^ {10}name: (\S+)$/m.exec(job)?.[1];
    expect(artifact(build)).toBe('weather-mcp-mcpb');
    expect(artifact(attach)).toBe('weather-mcp-mcpb');
  });
});

describe('every workflow', () => {
  const files = ['bundle.yml', 'ci.yml', 'publish.yml'];

  it.each(files)('%s pins each action by commit, with its version beside it', (file) => {
    const uses = workflowLines(file).filter((line) => /\buses:/.test(line));
    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses) {
      expect(line).toMatch(/^\s*(?:- )?uses: [\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    }
  });

  it('installs the same npm version', () => {
    const versions = files.map((file) => {
      const pins = [...workflowLines(file).join('\n').matchAll(/npm install -g npm@(\S+)/g)];
      expect(pins.length, file).toBeGreaterThan(0);
      return pins.map((pin) => pin[1]);
    });
    expect(new Set(versions.flat()).size).toBe(1);
    expect(versions[0][0]).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
