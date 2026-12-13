/**
 * The Claude Desktop bundle manifest builder (tools/mcpb/manifest.mjs).
 *
 * Reads package.json, server.json and the server's config source in the test, so the
 * manifest is pinned to the files it claims to copy. It never imports the packer: the
 * root install has none.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  SETTINGS,
  buildManifest,
  type PackageFacts,
  type ServerFacts,
  type SettingRow,
  type BundleManifest,
} from '../../tools/mcpb/manifest.mjs';

const read = (rel: string): string => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json')) as PackageFacts;
const server = JSON.parse(read('server.json')) as ServerFacts;
const manifest: BundleManifest = buildManifest({ pkg, server });

const row = (key: string): SettingRow => {
  const found = SETTINGS.find((r) => r.key === key);
  if (!found) throw new Error(`no row ${key}`);
  return found;
};

describe('bundle manifest: copied facts', () => {
  it('takes version, text, licence and Node range from the source files', () => {
    expect(manifest.version).toBe(pkg.version);
    expect(manifest.version).toBe(server.version);
    expect(manifest.description).toBe(server.description);
    expect(manifest.description.length).toBeLessThanOrEqual(100);
    expect(manifest.long_description).toBe(pkg.description);
    expect(manifest.license).toBe(pkg.license);
    expect(manifest.compatibility.runtimes.node).toBe(pkg.engines.node);
    expect(manifest.keywords).toEqual(pkg.keywords);
    expect(manifest.homepage).toBe(pkg.homepage);
    expect(manifest.support).toBe(pkg.bugs.url);
    expect(manifest.repository.url).toBe(pkg.repository.url.replace(/^git\+/, ''));
    expect(manifest.repository.url.startsWith('git+')).toBe(false);
  });

  it('declares generated tools and prompts and none of the omitted fields', () => {
    expect(manifest.tools_generated).toBe(true);
    expect(manifest.prompts_generated).toBe(true);
    for (const field of ['tools', 'prompts', 'icon', 'platforms']) {
      expect(manifest).not.toHaveProperty(field);
    }
    expect(manifest.compatibility).not.toHaveProperty('platforms');
  });
});

describe('bundle manifest: settings', () => {
  it('holds exactly the six variables, in order', () => {
    expect(SETTINGS.map((r) => r.variable)).toEqual([
      'WEATHER_UNITS',
      'ENABLED_TOOLS',
      'NCEI_API_TOKEN',
      'FIRMS_MAP_KEY',
      'GOOGLE_POLLEN_API_KEY',
      'GOOGLE_WEATHER_API_KEY',
    ]);
    expect(Object.keys(manifest.user_config)).toEqual(SETTINGS.map((r) => r.key));
    // Written out, so a key crossed with another provider's setting is seen here: the smoke cannot see it.
    expect(manifest.server.mcp_config.env).toEqual({
      WEATHER_UNITS: '${user_config.units}',
      ENABLED_TOOLS: '${user_config.tools}',
      NCEI_API_TOKEN: '${user_config.ncei}',
      FIRMS_MAP_KEY: '${user_config.firms}',
      GOOGLE_POLLEN_API_KEY: '${user_config.google_pollen}',
      GOOGLE_WEATHER_API_KEY: '${user_config.google_weather}',
    });
  });

  it('sets the defaults and marks only the four keys sensitive', () => {
    expect(row('units').default).toBe('imperial');
    expect(row('tools').default).toBe('basic');
    for (const key of ['ncei', 'firms', 'google_pollen', 'google_weather']) {
      expect(row(key).default).toBe('');
    }
    expect(SETTINGS.filter((r) => r.sensitive).map((r) => r.key))
      .toEqual(['ncei', 'firms', 'google_pollen', 'google_weather']);
    for (const field of Object.values(manifest.user_config)) {
      expect(field.type).toBe('string');
      expect(field.required).toBe(false);
    }
    const emitted = Object.entries(manifest.user_config).map(([key, f]) => [key, f.default, f.sensitive]);
    expect(emitted).toEqual([
      ['units', 'imperial', false],
      ['tools', 'basic', false],
      ['ncei', '', true],
      ['firms', '', true],
      ['google_pollen', '', true],
      ['google_weather', '', true],
    ]);
  });

  it('names a variable the server reads', () => {
    const source = ['src/config/api.ts', 'src/config/tools.ts', 'src/config/units.ts']
      .map(read).join('\n');
    for (const r of SETTINGS) {
      // units.ts reads its variables through a helper that takes the name.
      const read = r.variable === 'WEATHER_UNITS' ? `'${r.variable}'` : `process.env.${r.variable}`;
      expect(source, r.variable).toContain(read);
    }
  });

  it('points the two key hints at tool names that exist', () => {
    const tools = read('src/config/tools.ts');
    expect(row('firms').description).toMatch(/\+wildfire in Tools\)\.$/);
    expect(row('google_pollen').description).toMatch(/\+air_quality in Tools\)\.$/);
    expect(tools).toContain("'wildfire'");
    expect(tools).toContain("'air_quality'");
  });

  it('keeps every ${...} in server to __dirname or a user_config field with a default', () => {
    const text = JSON.stringify(manifest.server);
    const refs = [...text.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1] as string);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      if (ref === '__dirname') continue;
      expect(ref.startsWith('user_config.'), ref).toBe(true);
      const field = manifest.user_config[ref.slice('user_config.'.length)];
      expect(typeof field?.default, ref).toBe('string');
    }
  });
});

describe('bundle manifest: refusals', () => {
  const build = (settings: SettingRow[], s: ServerFacts = server): BundleManifest =>
    buildManifest({ pkg, server: s, settings });
  const copy = (): SettingRow[] => SETTINGS.map((r) => ({ ...r }));

  it('refuses when package.json and server.json versions differ', () => {
    expect(() => build(copy(), { ...server, version: `${pkg.version}.1` })).toThrow(/version/);
  });

  it('refuses a row with no default', () => {
    const rows = copy();
    const broken: Record<string, unknown> = { ...rows[2] };
    delete broken['default'];
    rows[2] = broken as unknown as SettingRow;
    expect(() => build(rows)).toThrow(/default/);
  });

  it('refuses a default that is not a string', () => {
    const rows = copy();
    rows[0] = { ...rows[0], default: 1 } as unknown as SettingRow;
    expect(() => build(rows)).toThrow(/default/);
  });

  it('refuses ${ in a default', () => {
    const rows = copy();
    rows[0] = { ...rows[0]!, default: '${user_config.tools}' };
    expect(() => build(rows)).toThrow(/\$\{/);
  });

  it('refuses ${ in a description', () => {
    const rows = copy();
    rows[1] = { ...rows[1]!, description: 'see ${__dirname}' };
    expect(() => build(rows)).toThrow(/\$\{/);
  });

  it('refuses a repeated key', () => {
    const rows = copy();
    rows[1] = { ...rows[1]!, key: rows[0]!.key };
    expect(() => build(rows)).toThrow(/key/);
  });

  it('refuses a repeated variable', () => {
    const rows = copy();
    rows[1] = { ...rows[1]!, variable: rows[0]!.variable };
    expect(() => build(rows)).toThrow(/variable/);
  });
});
