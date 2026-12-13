/**
 * Builds the Claude Desktop bundle manifest from package.json, server.json and
 * the SETTINGS rows. `user_config` and `env` are both built from the rows, so
 * they cannot disagree.
 *
 * Plain ESM, no dependency outside node:. It must not import the packer.
 * Command: node tools/mcpb/manifest.mjs <output-file>
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const SETTINGS = [
  {
    key: 'units',
    variable: 'WEATHER_UNITS',
    title: 'Units',
    description: 'imperial or metric.',
    default: 'imperial',
    sensitive: false,
  },
  {
    key: 'tools',
    variable: 'ENABLED_TOOLS',
    title: 'Tools',
    description: 'basic (a small starter set), standard, full or all, or a list such as basic,+air_quality. More tools use more of each conversation. A misspelled name is ignored, and with no valid name there are no tools.',
    default: 'basic',
    sensitive: false,
  },
  {
    key: 'ncei',
    variable: 'NCEI_API_TOKEN',
    title: 'NCEI token (optional)',
    description: "US climate normals from NCEI's own service. Free registration. Leave empty for the keyless source.",
    default: '',
    sensitive: true,
  },
  {
    key: 'firms',
    variable: 'FIRMS_MAP_KEY',
    title: 'NASA FIRMS map key (optional)',
    description: 'Wildfire detections for up to 5 days. Free registration. Leave empty for the last 24 hours. Needs the wildfire tool (+wildfire in Tools).',
    default: '',
    sensitive: true,
  },
  {
    key: 'google_pollen',
    variable: 'GOOGLE_POLLEN_API_KEY',
    title: 'Google Pollen key (optional)',
    description: 'Pollen outside Europe. Needs a Google Cloud billing account. Leave empty to go without. Needs the air quality tool (+air_quality in Tools).',
    default: '',
    sensitive: true,
  },
  {
    key: 'google_weather',
    variable: 'GOOGLE_WEATHER_API_KEY',
    title: 'Google Weather key (optional)',
    description: 'Official alerts in more countries. Needs a Google Cloud billing account. Leave empty to go without.',
    default: '',
    sensitive: true,
  },
];

const PRIVACY_URL = 'https://github.com/weather-mcp/weather-mcp/blob/main/SECURITY.md#what-leaves-your-machine-and-what-stays-on-it';
const DOCS_URL = 'https://github.com/weather-mcp/weather-mcp/blob/main/docs/CLIENT_SETUP.md';

function validateSettings(settings) {
  const keys = new Set();
  const variables = new Set();
  for (const row of settings) {
    if (typeof row.default !== 'string') {
      throw new Error(`Setting "${row.key}" has no string default`);
    }
    for (const text of [row.key, row.variable, row.title, row.description, row.default]) {
      if (typeof text === 'string' && text.includes('${')) {
        throw new Error(`Setting "${row.key}" holds "\${"`);
      }
    }
    if (keys.has(row.key)) throw new Error(`Setting key "${row.key}" repeats`);
    if (variables.has(row.variable)) throw new Error(`Setting variable "${row.variable}" repeats`);
    keys.add(row.key);
    variables.add(row.variable);
  }
}

export function buildManifest({ pkg, server, settings = SETTINGS }) {
  if (pkg.version !== server.version) {
    throw new Error(`package.json version ${pkg.version} differs from server.json version ${server.version}`);
  }
  validateSettings(settings);

  const userConfig = {};
  const env = {};
  for (const row of settings) {
    userConfig[row.key] = {
      type: 'string',
      title: row.title,
      description: row.description,
      required: false,
      default: row.default,
      sensitive: row.sensitive,
    };
    env[row.variable] = `\${user_config.${row.key}}`;
  }

  return {
    manifest_version: '0.3',
    name: 'weather-mcp',
    display_name: 'Weather',
    version: pkg.version,
    description: server.description,
    long_description: pkg.description,
    author: { name: pkg.author },
    license: pkg.license,
    keywords: pkg.keywords,
    homepage: pkg.homepage,
    documentation: DOCS_URL,
    support: pkg.bugs.url,
    repository: { type: 'git', url: pkg.repository.url.replace(/^git\+/, '') },
    privacy_policies: [PRIVACY_URL],
    server: {
      type: 'node',
      entry_point: 'dist/index.js',
      mcp_config: {
        command: 'node',
        args: ['${__dirname}/dist/index.js'],
        env,
      },
    },
    tools_generated: true,
    prompts_generated: true,
    compatibility: { runtimes: { node: pkg.engines.node } },
    user_config: userConfig,
  };
}

// Guarded so an import never runs it; argv[1] is absent under `node -e`.
const isMain = process.argv[1] !== undefined
  && fileURLToPath(import.meta.url) === resolve(process.argv[1]);

if (isMain) {
  const output = process.argv[2];
  if (process.argv.length !== 3 || !output) {
    process.stderr.write('usage: node tools/mcpb/manifest.mjs <output-file>\n');
    process.exit(2);
  }
  const read = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
  const manifest = buildManifest({ pkg: read('../../package.json'), server: read('../../server.json') });
  writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`);
}
