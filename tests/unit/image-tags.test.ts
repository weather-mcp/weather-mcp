/** Which tags a release gives the container image. `latest` must move only forward. */

import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { IMAGE, imageTags, parseRemoteTags } from '../../scripts/lib/image-tags.mjs';

const SCRIPT = fileURLToPath(new URL('../../scripts/lib/image-tags.mjs', import.meta.url));

describe('imageTags', () => {
  it('gives latest to the highest tag', () => {
    expect(imageTags('v1.80.0', ['v1.79.0', 'v1.80.0', 'v1.78.1'])).toEqual(['1.80.0', 'latest']);
  });

  it('gives latest to the only tag', () => {
    expect(imageTags('v1.0.0', ['v1.0.0'])).toEqual(['1.0.0', 'latest']);
  });

  it.each([
    ['patch', 'v1.80.1'],
    ['minor', 'v1.81.0'],
    ['major', 'v2.0.0'],
  ])('keeps latest from a tag when a higher %s exists', (_part, higher) => {
    expect(imageTags('v1.80.0', ['v1.80.0', higher])).toEqual(['1.80.0']);
  });

  it('compares numbers, not text', () => {
    const tags = ['v1.9.9', 'v1.10.0'];
    expect(imageTags('v1.10.0', tags)).toEqual(['1.10.0', 'latest']);
    expect(imageTags('v1.9.9', tags)).toEqual(['1.9.9']);
  });

  it('lets a higher major win over a lower minor and patch', () => {
    expect(imageTags('v2.0.0', ['v1.99.99', 'v2.0.0'])).toEqual(['2.0.0', 'latest']);
  });

  it('gives a pre-release only its version, even when it is the highest', () => {
    expect(imageTags('v2.0.0-rc.1', ['v1.80.0', 'v2.0.0-rc.1'])).toEqual(['2.0.0-rc.1']);
  });

  it('accepts a hyphen inside a pre-release part, as npm does', () => {
    expect(imageTags('v1.80.0-rc--a.1', ['v1.80.0-rc--a.1'])).toEqual(['1.80.0-rc--a.1']);
  });

  it('does not let a higher pre-release take latest from a plain tag', () => {
    expect(imageTags('v1.80.0', ['v1.80.0', 'v2.0.0-rc.1'])).toEqual(['1.80.0', 'latest']);
  });

  it('ignores other names in the list', () => {
    expect(imageTags('v1.80.0', ['v1.80.0', 'v9', 'v9.9', '9.9.9', 'old/v9.9.9', 'vnext'])).toEqual(['1.80.0', 'latest']);
  });

  it.each(['main', 'v1.2', '1.2.3', '', 'v1.2.3.4', 'v1.2.3-', 'v1.2.3+build', 'v1.2.3\n', ' v1.2.3', 'v01.2.3'])(
    'refuses %j as a release tag',
    (tag) => {
      // The list holds it, so only the form can refuse it.
      expect(() => imageTags(tag, [tag, 'v1.2.3'])).toThrow(/not a release tag/);
    },
  );

  it.each([
    ['empty', []],
    ['without the tag', ['v1.79.0']],
  ])('refuses a list that is %s', (_what, tags) => {
    expect(() => imageTags('v1.80.0', tags)).toThrow(/does not hold v1\.80\.0/);
  });
});

describe('parseRemoteTags', () => {
  const sha = '8de6ee18974b7d7257b54337c3d7e67377fa7417';

  it('reads tag names and ignores other lines, with either line ending', () => {
    const lines = [`${sha}\trefs/tags/v1.79.0`, `${sha}\trefs/heads/v9.9.9`, 'warning: redirecting', `${sha}\trefs/tags/v1.78.0`, ''];
    expect(parseRemoteTags(lines.join('\n'))).toEqual(['v1.79.0', 'v1.78.0']);
    expect(parseRemoteTags(lines.join('\r\n'))).toEqual(['v1.79.0', 'v1.78.0']);
  });
});

describe('the command', () => {
  const run = (args: string[], input: string) => spawnSync(process.execPath, [SCRIPT, ...args], { input, encoding: 'utf8' });
  const list = [
    '532ff9becd1bbe5bf5825c4df9895e31cdf5c701\trefs/tags/v1.78.0',
    '8de6ee18974b7d7257b54337c3d7e67377fa7417\trefs/tags/v1.79.0',
    '',
  ].join('\n');

  it('prints one full image name per line', () => {
    const result = run(['v1.79.0'], list);
    expect(result.stderr).toBe('');
    expect(result.stdout).toBe('ghcr.io/weather-mcp/weather-mcp:1.79.0\nghcr.io/weather-mcp/weather-mcp:latest\n');
    expect(result.status).toBe(0);
    expect(IMAGE).toBe('ghcr.io/weather-mcp/weather-mcp');
  });

  it('prints nothing and exits 1 on an empty list', () => {
    const result = run(['v1.79.0'], '');
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('does not hold v1.79.0');
    expect(result.status).toBe(1);
  });

  it('exits 2 without exactly one tag', () => {
    expect(run([], list).status).toBe(2);
    expect(run(['v1.79.0', 'v1.78.0'], list).status).toBe(2);
  });
});
