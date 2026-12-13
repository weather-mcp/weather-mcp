/**
 * The Claude Desktop bundle checks (tools/mcpb/checks.mjs), on small trees built here.
 * launcherScript is run for real in tests/integration/mcpb-scripts.test.ts.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { configProblems, contentProblems } from '../../tools/mcpb/checks.mjs';

const CHECKOUT = '/opt/build/weather-checkout';
// Built from parts: check-doc-versions.sh refuses a literal home path in a committed file.
const homePath = (root: string, name: string): string => ['', root, name, 'x.js'].join('/');

let dir = '';

function put(rel: string, content: string | Buffer): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), content);
}

function putJson(rel: string, value: unknown): void {
  put(rel, JSON.stringify(value));
}

const problems = (): string[] => contentProblems(dir, { checkoutDir: CHECKOUT });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mcpb-checks-'));
  put('LICENSE', 'MIT');
  put('README.md', '# Weather');
  put('dist/index.js', '// entry');
  putJson('manifest.json', { version: '1.2.3' });
  putJson('package.json', {
    version: '1.2.3',
    dependencies: { '@scope/one': '1.0.0' },
    optionalDependencies: { two: '1.0.0' },
  });
  putJson('node_modules/@scope/one/package.json', {});
  putJson('node_modules/two/package.json', {});
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('contentProblems', () => {
  it('finds nothing in a clean tree', () => {
    expect(problems()).toEqual([]);
  });

  describe('stays quiet on', () => {
    const clean: Array<{ name: string; rel: string; content: string | Buffer }> = [
      { name: "a dependency's own test file", rel: 'node_modules/two/test/x.test.js', content: '' },
      { name: 'a home path in a dependency', rel: 'node_modules/two/x.js', content: homePath('home', 'alice') },
      { name: 'the /home/you/ placeholder', rel: 'README.md', content: 'cd /home/you/weather-mcp' },
      { name: 'the /home/user/ placeholder', rel: 'README.md', content: 'cd /home/user/weather-mcp' },
      { name: 'the container home /home/node/', rel: 'README.md', content: '-v weather-mcp:/home/node/.weather-mcp' },
      { name: 'a URL that ends in /home/', rel: 'README.md', content: '[SNOTEL](https://example.gov/wcc/home/) | snow and/or ice' },
      { name: 'a binary file', rel: 'dist/x.bin', content: Buffer.from([0x00, 0xff, 0xfe, 0x80, 0xc3]) },
    ];
    for (const row of clean) {
      it(row.name, () => {
        put(row.rel, row.content);
        expect(problems()).toEqual([]);
      });
    }
  });

  describe('reports', () => {
    const bad: Array<{ name: string; rel: string; content: string | Buffer; problem: string }> = [
      { name: 'an extra top-level file', rel: 'notes.txt', content: '', problem: 'The top level holds notes.txt, which does not belong there.' },
      { name: 'an .env file', rel: 'dist/.env', content: '', problem: 'dist/.env must not ship.' },
      { name: 'an .env variant in a dependency', rel: 'node_modules/two/.env.local', content: '', problem: 'node_modules/two/.env.local must not ship.' },
      { name: 'an .npmrc', rel: 'node_modules/two/.npmrc', content: '', problem: 'node_modules/two/.npmrc must not ship.' },
      { name: 'a saved-locations file', rel: 'dist/locations.json', content: '{}', problem: 'dist/locations.json must not ship.' },
      { name: 'a test file of ours', rel: 'dist/x.test.js', content: '', problem: 'dist/x.test.js is a test file.' },
      { name: 'a Linux home path', rel: 'dist/x.js', content: homePath('home', 'alice'), problem: 'dist/x.js holds a home path.' },
      { name: 'a macOS home path', rel: 'dist/x.js', content: homePath('Users', 'alice.b'), problem: 'dist/x.js holds a home path.' },
      { name: 'a Windows home path', rel: 'dist/x.js', content: ['C:', 'Users', 'alice'].join('\\'), problem: 'dist/x.js holds a home path.' },
      { name: 'a home path beside a placeholder', rel: 'README.md', content: `/home/you/x ${homePath('home', 'alice')}`, problem: 'README.md holds a home path.' },
      {
        name: 'the checkout path in a binary file of a dependency',
        rel: 'node_modules/two/x.node',
        content: Buffer.concat([Buffer.from([0x00, 0xff]), Buffer.from(CHECKOUT), Buffer.from([0xfe])]),
        problem: 'node_modules/two/x.node holds the path of the checkout that packed it.',
      },
      { name: 'another manifest version', rel: 'manifest.json', content: '{"version":"1.2.4"}', problem: 'The manifest version 1.2.4 is not the package version 1.2.3.' },
      { name: 'a manifest that is not JSON', rel: 'manifest.json', content: '{', problem: 'manifest.json is missing or is not a JSON object.' },
    ];
    for (const row of bad) {
      it(row.name, () => {
        put(row.rel, row.content);
        expect(problems()).toEqual([row.problem]);
      });
    }

    for (const name of ['LICENSE', 'README.md', 'dist']) {
      it(`a missing ${name}`, () => {
        rmSync(join(dir, name), { recursive: true });
        expect(problems()).toEqual([`The top level has no ${name}.`]);
      });
    }

    for (const name of ['@scope/one', 'two']) {
      it(`the missing dependency ${name}`, () => {
        rmSync(join(dir, 'node_modules', name), { recursive: true });
        expect(problems()).toEqual([`The dependency ${name} is not in node_modules.`]);
      });
    }

    it('a package.json with no version, even when the manifest has none', () => {
      putJson('package.json', {});
      putJson('manifest.json', {});
      expect(problems()).toEqual(['The manifest version undefined is not the package version undefined.']);
    });

    it('a link into the checkout', () => {
      symlinkSync(`${CHECKOUT}/src`, join(dir, 'node_modules/two/link'));
      expect(problems()).toEqual(['node_modules/two/link holds the path of the checkout that packed it.']);
    });
  });

  it('refuses an empty checkout path', () => {
    expect(() => contentProblems(dir, { checkoutDir: '' })).toThrow(/needs the checkout directory/);
  });
});

describe('configProblems', () => {
  const config = { command: 'node', args: ['/x/dist/index.js'], env: { WEATHER_UNITS: 'imperial', FIRMS_MAP_KEY: '' } };

  it('finds nothing in a resolved command, empty values included', () => {
    expect(configProblems(config)).toEqual([]);
    expect(configProblems({ command: 'node' })).toEqual([]);
  });

  const rows: Array<{ name: string; config: Parameters<typeof configProblems>[0]; problem: string }> = [
    { name: 'no result', config: undefined, problem: 'The manifest resolves to no start command.' },
    { name: 'a missing command', config: { args: [] }, problem: 'The start command is missing.' },
    { name: 'an empty command', config: { ...config, command: '' }, problem: 'The start command is missing.' },
    {
      name: 'a variable left in the command',
      config: { ...config, command: '${__dirname}/node' },
      problem: 'The start command still holds ${__dirname} after the settings are filled in.',
    },
    {
      name: 'a setting left in a value',
      config: { ...config, env: { ...config.env, FIRMS_MAP_KEY: '${user_config.firms}' } },
      problem: 'FIRMS_MAP_KEY still holds ${user_config.firms} after the settings are filled in.',
    },
    {
      name: 'a setting left in an argument',
      config: { ...config, args: ['/x/dist/index.js', '--units=${user_config.units}'] },
      problem: 'Argument 2 still holds ${user_config.units} after the settings are filled in.',
    },
    {
      name: 'an unclosed variable',
      config: { ...config, args: ['${user_config'] },
      problem: 'Argument 1 still holds ${user_config after the settings are filled in.',
    },
  ];
  for (const row of rows) {
    it(`reports ${row.name}`, () => {
      expect(configProblems(row.config)).toEqual([row.problem]);
    });
  }
});
