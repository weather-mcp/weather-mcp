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
  expect([...jobs.keys()]).toEqual(['build', 'publish-npm', 'image', 'attest-image']);
};

const step = (name: string, title: string): string[] => {
  const found = steps(name).filter((s) => titleOf(s) === title);
  expect(found, `step "${title}" in ${name}`).toHaveLength(1);
  return found[0] as string[];
};

/** The job's own `if:` lines, not those of its steps. */
const jobIfs = (name: string): string[] => job(name).filter((l) => /^ {4}if:/.test(l)).map((l) => l.trim());
const scriptOf = (source: string[]): string => block(source, 'run').join('\n');
const pack = '${{ steps.pack.outputs.tarball }}';
const packedIntegrity = '${{ needs.build.outputs.integrity }}';

describe('publish.yml jobs and permissions', () => {
  it('has exactly four jobs', requireJobs);

  it('gives each job exactly the permissions it needs', () => {
    requireJobs();
    expect(block(top, 'permissions')).toEqual(['contents: read']);
    expect(block(job('build'), 'permissions')).toEqual(['contents: read']);
    expect(block(job('publish-npm'), 'permissions').map((l) => l.replace(/\s+#.*/, ''))).toEqual(['id-token: write']);
    expect(block(job('image'), 'permissions')).toEqual(['contents: read', 'packages: write']);
    expect(block(job('attest-image'), 'permissions')).toEqual(['id-token: write', 'attestations: write']);
  });

  it('grants nothing anywhere else', () => {
    const count = (text: string): number => lines.filter((line) => line.includes(text)).length;
    expect(count('permissions:')).toBe(5);
    expect(count('packages:')).toBe(1);
    expect(count('id-token')).toBe(2);
    expect(count('write-all')).toBe(0);
  });

  it('starts the npm job only after the build, for tags only', () => {
    requireJobs();
    expect(block(job('build'), 'needs')).toEqual([]);
    expect(jobIfs('build')).toEqual([]);
    expect(block(job('publish-npm'), 'needs')).toEqual(['build']);
    expect(jobIfs('publish-npm')).toEqual(["if: github.ref_type == 'tag'"]);
  });

  it('starts each image job only after the one before it, for tags only', () => {
    requireJobs();
    expect(block(job('image'), 'needs')).toEqual(['publish-npm']);
    expect(job('image').filter((l) => /^ {4}if:/.test(l))).toEqual(["    if: github.ref_type == 'tag'"]);
    expect(block(job('attest-image'), 'needs')).toEqual(['image']);
  });

  it('bounds the build and the npm job', () => {
    expect(value(job('build'), 'timeout-minutes')).toBe('20');
    expect(value(job('publish-npm'), 'timeout-minutes')?.replace(/\s+#.*/, '')).toBe('20');
  });

  it('bounds both image jobs', () => {
    expect(value(job('image'), 'timeout-minutes')).toBe('30');
    expect(value(job('attest-image'), 'timeout-minutes')).toBe('10');
  });
});

describe('build', () => {
  it('keeps its steps, in order, and uploads last, right after the smoke', () => {
    expect(steps('build').map(titleOf)).toEqual([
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
      'Upload npm package',
    ]);
  });

  it('leaves no credentials in the checkout', () => {
    expect(value(step('build', 'actions/checkout'), 'persist-credentials')).toBe('false');
  });

  it('lets no step be skipped or fail quietly', () => {
    expect(steps('build').flat().filter((l) => /^\s+(- )?if:/.test(l))).toEqual([]);
    expect(job('build').filter((l) => l.includes('continue-on-error'))).toEqual([]);
  });

  it('packs once in the whole file', () => {
    expect(lines.join('\n').match(/\bnpm\s+pack\b/g)).toHaveLength(1);
    expect(scriptOf(step('build', 'Pack'))).toContain('npm pack');
    expect(value(step('build', 'Pack'), 'id')).toBe('pack');
  });

  it('smokes and uploads the packed file, and hands on its hash', () => {
    expect(value(step('build', 'Tarball smoke'), 'TARBALL')).toBe(pack);
    expect(scriptOf(step('build', 'Tarball smoke'))).toBe('./scripts/smoke-tarball.sh "$TARBALL"');
    const upload = step('build', 'Upload npm package');
    expect(actionOf(upload)).toBe('actions/upload-artifact');
    expect(value(upload, 'path')).toBe(pack);
    expect(value(upload, 'if-no-files-found')).toBe('error');
    expect(value(upload, 'overwrite')?.replace(/\s+#.*/, '')).toBe('true');
    expect(block(job('build'), 'outputs')).toEqual(['integrity: ${{ steps.pack.outputs.integrity }}']);
  });
});

describe('publish-npm', () => {
  it('keeps its steps, in order', () => {
    expect(steps('publish-npm').map(titleOf)).toEqual([
      'actions/setup-node',
      'Update npm',
      'Download npm package',
      'Check the tarball',
      'Skip if version already published',
      'Publish to npm',
      'Verify publication',
    ]);
  });

  it('uses exactly these actions, so it has no checkout', () => {
    expect(steps('publish-npm').map(actionOf).filter((a) => a !== undefined)).toEqual([
      'actions/setup-node',
      'actions/download-artifact',
    ]);
  });

  it('runs no build, no test and no script of the project', () => {
    const forbidden = /\bnpm\s+(ci|run|test|pack|exec)\b|\bnpx\b|scripts\//;
    // The control: the same expression finds the commands of the build job.
    expect(steps('build').map(scriptOf).filter((script) => forbidden.test(script)).length).toBeGreaterThan(0);
    expect(steps('publish-npm').map(scriptOf).filter((script) => forbidden.test(script))).toEqual([]);
  });

  it('installs only the pinned npm, with no install scripts', () => {
    expect(scriptOf(step('publish-npm', 'Update npm'))).toMatch(
      /^npm install -g npm@\d+\.\d+\.\d+ --ignore-scripts && npm --version$/,
    );
    const installs = steps('publish-npm').map(scriptOf).join('\n').match(/\bnpm\s+(install|i|add)\b/g);
    expect(installs).toHaveLength(1);
  });

  it('skips only the publish and its check, and only for a published version', () => {
    const conditions = steps('publish-npm').flatMap((s) => {
      const condition = s.find((l) => /^\s+(- )?if:/.test(l));
      return condition === undefined ? [] : [[titleOf(s), condition.trim()]];
    });
    const unpublished = "if: steps.check.outputs.already_published == 'false'";
    expect(conditions).toEqual([
      ['Publish to npm', unpublished],
      ['Verify publication', unpublished],
    ]);
    const skip = step('publish-npm', 'Skip if version already published');
    expect(value(skip, 'id')).toBe('check');
    expect(block(skip, 'run')).toEqual([
      '|',
      'if npm view "@dangahagan/weather-mcp@${PKG_VERSION}" version >/dev/null 2>&1; then',
      'echo "already_published=true" >> "$GITHUB_OUTPUT"',
      'echo "::notice::v${PKG_VERSION} is already on npm — skipping publish"',
      'else',
      'echo "already_published=false" >> "$GITHUB_OUTPUT"',
      'fi',
    ]);
    expect(job('publish-npm').filter((l) => l.includes('continue-on-error'))).toEqual([]);
  });

  it('downloads the artifact that build uploads', () => {
    const upload = block(step('build', 'Upload npm package'), 'with');
    const download = block(step('publish-npm', 'Download npm package'), 'with');
    expect(upload).toContain('name: npm-package');
    expect(download).toEqual(['name: npm-package', 'path: ${{ runner.temp }}/package']);
  });

  it('checks the file against the hash that build gave, then publishes and verifies that file', () => {
    const check = step('publish-npm', 'Check the tarball');
    expect(value(check, 'id')).toBe('tarball');
    expect(value(check, 'shell')).toBe('bash');
    expect(block(check, 'env')).toEqual([`EXPECTED_INTEGRITY: ${packedIntegrity}`]);
    expect(scriptOf(check)).toMatch(
      /\nTARBALL="\$\{TARBALLS\[0\]\}"\nINTEGRITY="sha512-\$\(openssl dgst -sha512 -binary "\$TARBALL" \| base64 -w0\)"\nif \[ "\$INTEGRITY" != "\$EXPECTED_INTEGRITY" \]; then\necho "::error::.*\nexit 1\nfi\n/,
    );
    expect(block(check, 'run').filter((l) => l.includes('GITHUB_OUTPUT'))).toEqual([
      'echo "tarball=${TARBALL}" >> "$GITHUB_OUTPUT"',
      'echo "version=${PKG_VERSION}" >> "$GITHUB_OUTPUT"',
    ]);

    const version = 'PKG_VERSION: ${{ steps.tarball.outputs.version }}';
    expect(block(step('publish-npm', 'Skip if version already published'), 'env')).toEqual([version]);

    const publish = step('publish-npm', 'Publish to npm');
    expect(block(publish, 'env')).toEqual(['TARBALL: ${{ steps.tarball.outputs.tarball }}']);
    expect(scriptOf(publish)).toBe('npm publish "$TARBALL" --access public');

    const verify = step('publish-npm', 'Verify publication');
    expect(value(verify, 'shell')).toBe('bash');
    expect(block(verify, 'env')).toEqual([version, `EXPECTED_INTEGRITY: ${packedIntegrity}`]);
    expect(scriptOf(verify)).toMatch(
      /\nif \[ "\$SERVED" = "\$EXPECTED_INTEGRITY" \]; then\necho .*\nexit 0\nfi\necho "::error::.*\nexit 1\nfi\n/,
    );
  });

  it('writes the outputs of the check only after every check', () => {
    const script = block(step('publish-npm', 'Check the tarball'), 'run');
    const lastRefusal = script.lastIndexOf('exit 1');
    const outputs = script.flatMap((line, at) => (line.includes('GITHUB_OUTPUT') ? [at] : []));
    expect(lastRefusal).toBeGreaterThan(0);
    expect(outputs).toHaveLength(2);
    for (const at of outputs) expect(at).toBeGreaterThan(lastRefusal);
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
  it('puts no expression inside a script', () => {
    const scripts = (name: string): string[] => steps(name).map(scriptOf).filter((script) => script !== '');
    expect([...jobs.keys()].map((name) => [name, scripts(name).length])).toEqual([
      ['build', 8],
      ['publish-npm', 5],
      ['image', 3],
      ['attest-image', 0],
    ]);
    for (const script of [...jobs.keys()].flatMap(scripts)) expect(script).not.toContain('${{');
    // GitHub fills in an expression in a shell comment too, and `lines` has no comments.
    expect(read('publish.yml').split('\n').filter((l) => l.trimStart().startsWith('#') && l.includes('${{'))).toEqual([]);
  });

  it('pins the two artifact actions as bundle.yml does', () => {
    const pins = (source: string[]): string[] =>
      source.flatMap((line) => /uses: (actions\/(?:upload|download)-artifact@.*)$/.exec(line)?.[1] ?? []).sort();
    expect(pins(lines)).toHaveLength(2);
    expect(pins(lines)).toEqual(pins(read('bundle.yml').split('\n')));
  });

  it.each(['publish.yml', 'ci.yml'])('pins every action in %s to a commit and names its version', (file) => {
    const uses = read(file).split('\n').filter((line) => /^\s*(- )?uses:/.test(line));
    expect(uses.length).toBeGreaterThan(1);
    for (const line of uses) expect(line).toMatch(/uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  });
});
