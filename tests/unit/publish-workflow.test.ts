/**
 * Locks on the release workflow. npm trusts this file, so which job may hold an identity token is
 * a right to publish to npm. The repo has no YAML parser, so this reads the text by indentation.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (name: string): string =>
  readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const indentOf = (line: string): number => line.length - line.trimStart().length;

const lines = read('publish.yml')
  .split('\n')
  .filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'));

// The top block is everything up to `jobs:`; a job starts at two spaces, a step at six.
const jobsAt = lines.indexOf('jobs:');
const top = lines.slice(0, jobsAt);
const jobs = new Map<string, string[]>();
let current: string[] = [];
for (const line of lines.slice(jobsAt + 1)) {
  if (indentOf(line) <= 2) {
    current = [];
    jobs.set(line.trim().replace(/:$/, ''), current);
  } else {
    current.push(line);
  }
}

const job = (name: string): string[] => {
  const found = jobs.get(name);
  if (!found || found.length === 0) throw new Error(`job ${name} not found`);
  return found;
};

/** The lines of `key:` and everything nested under it, trimmed; its inline value is the first entry. */
function block(source: string[], key: string): string[] {
  const at = source.findIndex((line) => line.trim().replace(/^- /, '').startsWith(`${key}:`));
  if (at === -1) return [];
  const first = source[at] as string;
  const indent = first.indexOf(`${key}:`);
  const rest = source.slice(at + 1);
  const end = rest.findIndex((line) => indentOf(line) <= indent);
  const inline = first.slice(indent + key.length + 1).trim();
  return [...(inline === '' ? [] : [inline]), ...(end === -1 ? rest : rest.slice(0, end)).map((line) => line.trim())];
}

function steps(name: string): string[][] {
  const result: string[][] = [];
  const body = job(name);
  for (const line of body.slice(body.indexOf('    steps:') + 1)) {
    if (line.startsWith('      - ')) result.push([line]);
    else result.at(-1)?.push(line);
  }
  return result;
}

const value = (source: string[], key: string): string | undefined => block(source, key)[0];
const actionOf = (step: string[]): string | undefined => value(step, 'uses')?.replace(/@.*/, '');
const titleOf = (step: string[]): string | undefined => value(step, 'name') ?? actionOf(step);

const requireJobs = (): void => {
  expect([...jobs.keys()]).toEqual(['publish-npm', 'image', 'attest-image']);
};

const step = (name: string, title: string): string[] => {
  const found = steps(name).filter((s) => titleOf(s) === title);
  expect(found, `step "${title}" in ${name}`).toHaveLength(1);
  return found[0] as string[];
};

describe('publish.yml jobs and permissions', () => {
  it('has exactly three jobs', requireJobs);

  it('gives each job exactly the permissions it needs', () => {
    requireJobs();
    expect(block(top, 'permissions')).toEqual(['contents: read']);
    expect(block(job('publish-npm'), 'permissions').map((l) => l.replace(/\s+#.*/, ''))).toEqual(['contents: read', 'id-token: write']);
    expect(block(job('image'), 'permissions')).toEqual(['contents: read', 'packages: write']);
    expect(block(job('attest-image'), 'permissions')).toEqual(['id-token: write', 'attestations: write']);
  });

  it('grants nothing anywhere else', () => {
    const count = (text: string): number => lines.filter((line) => line.includes(text)).length;
    expect(count('permissions:')).toBe(4);
    expect(count('packages:')).toBe(1);
    expect(count('id-token')).toBe(2);
    expect(count('write-all')).toBe(0);
  });

  it('starts each image job only after the one before it, for tags only', () => {
    requireJobs();
    expect(block(job('image'), 'needs')).toEqual(['publish-npm']);
    expect(job('image').filter((l) => /^ {4}if:/.test(l))).toEqual(["    if: github.ref_type == 'tag'"]);
    expect(block(job('attest-image'), 'needs')).toEqual(['image']);
  });

  it('bounds both image jobs', () => {
    expect(value(job('image'), 'timeout-minutes')).toBe('30');
    expect(value(job('attest-image'), 'timeout-minutes')).toBe('10');
  });
});

describe('publish-npm', () => {
  it('keeps its steps, in order', () => {
    expect(steps('publish-npm').map(titleOf)).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'Update npm',
      'Verify version consistency',
      'Install dependencies',
      'Build',
      'Test',
      'Audit shipped dependencies',
      'Pack',
      'Tarball smoke',
      'Skip if version already published',
      'Publish to npm',
      'Verify publication',
    ]);
  });
});

describe('image', () => {
  it('builds and smokes, then chooses the tags, logs in and pushes', () => {
    expect(steps('image').map(titleOf)).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'Set up Buildx',
      'Version',
      'Build the amd64 image',
      'Image smoke',
      'Choose the tags',
      'Log in to ghcr.io',
      'Build and push both platforms',
    ]);
  });

  it('uses exactly these actions, in order', () => {
    expect(steps('image').map(actionOf).filter((a) => a !== undefined)).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'docker/setup-buildx-action',
      'docker/build-push-action',
      'docker/login-action',
      'docker/build-push-action',
    ]);
  });

  it('lets no step be skipped or fail quietly', () => {
    const body = job('image');
    expect(steps('image').flat().filter((l) => /^\s+(- )?if:/.test(l))).toEqual([]);
    expect(body.filter((l) => l.includes('continue-on-error'))).toEqual([]);
  });

  it('leaves no credentials in the checkout', () => {
    expect(value(step('image', 'actions/checkout'), 'persist-credentials')).toBe('false');
  });

  it('pins the builder image by digest', () => {
    const options = value(step('image', 'Set up Buildx'), 'driver-opts');
    expect(options).toMatch(/^image=moby\/buildkit:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
  });

  it('smokes the image it built and loaded', () => {
    const build = step('image', 'Build the amd64 image');
    expect(value(build, 'platforms')).toBe('linux/amd64');
    expect(value(build, 'load')).toBe('true');
    expect(value(build, 'push')).toBeUndefined();
    expect(value(build, 'tags')).toBe('weather-mcp:smoke');
    expect(block(step('image', 'Image smoke'), 'run')).toEqual(['./scripts/smoke-image.sh weather-mcp:smoke']);
  });

  it('builds both images the same way from the checkout', () => {
    const build = step('image', 'Build the amd64 image');
    const push = step('image', 'Build and push both platforms');
    const args = ['|', 'VERSION=${{ steps.version.outputs.version }}', 'REVISION=${{ github.sha }}'];
    for (const each of [build, push]) {
      expect(value(each, 'context')).toBe('.');
      expect(block(each, 'build-args')).toEqual(args);
      expect(value(each, 'provenance')).toBe('false');
      expect(value(each, 'sbom')).toBe('false');
      expect(value(each, 'DOCKER_BUILD_RECORD_UPLOAD')).toBe('false');
    }
  });

  it('pushes both platforms under the chosen tags and hands on the digest', () => {
    const push = step('image', 'Build and push both platforms');
    expect(value(push, 'platforms')).toBe('linux/amd64,linux/arm64');
    expect(value(push, 'push')).toBe('true');
    expect(value(push, 'id')).toBe('push');
    expect(block(push, 'tags')).toEqual(['${{ steps.tags.outputs.tags }}']);
    expect(block(job('image'), 'outputs')).toEqual(['digest: ${{ steps.push.outputs.digest }}']);
  });

  it('chooses the tags with the tested script, in a shell that stops on a failed git', () => {
    const tags = step('image', 'Choose the tags');
    expect(value(tags, 'id')).toBe('tags');
    expect(value(tags, 'shell')).toBe('bash');
    expect(block(tags, 'run')).toEqual([
      '|',
      `TAGS=$(git ls-remote --tags --refs origin 'v*' | node scripts/lib/image-tags.mjs "$GITHUB_REF_NAME")`,
      'echo "$TAGS"',
      '{',
      "echo 'tags<<END_OF_TAGS'",
      'echo "$TAGS"',
      'echo END_OF_TAGS',
      '} >> "$GITHUB_OUTPUT"',
    ]);
  });

  it('lets one image job run at a time, whatever the tag, so latest cannot go back', () => {
    expect(block(job('image'), 'concurrency')).toEqual(['group: publish-image', 'cancel-in-progress: false']);
  });
});

describe('attest-image', () => {
  it('runs one GitHub action and no script', () => {
    expect(steps('attest-image').map(actionOf)).toEqual(['actions/attest']);
    expect(block(job('attest-image'), 'run')).toEqual([]);
  });

  it('signs the pushed digest, by name without a tag', () => {
    const [attest = []] = steps('attest-image');
    expect(block(attest, 'with')).toEqual([
      'subject-name: ghcr.io/weather-mcp/weather-mcp',
      'subject-digest: ${{ needs.image.outputs.digest }}',
    ]);
  });
});

describe('workflow hygiene', () => {
  it('puts no expression inside a script in the image jobs', () => {
    const scripts = ['image', 'attest-image'].flatMap(steps).map((s) => block(s, 'run')).filter((run) => run.length > 0);
    expect(scripts).toHaveLength(3);
    for (const script of scripts) expect(script.join('\n')).not.toContain('${{');
  });

  it.each(['publish.yml', 'ci.yml'])('pins every action in %s to a commit and names its version', (file) => {
    const uses = read(file).split('\n').filter((line) => /^\s*(- )?uses:/.test(line));
    expect(uses.length).toBeGreaterThan(1);
    for (const line of uses) expect(line).toMatch(/uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  });
});
