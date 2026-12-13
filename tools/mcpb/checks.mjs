/**
 * Checks an unpacked Claude Desktop bundle and its resolved start command.
 *
 * Plain ESM, no dependency outside node:. It must not import the packer: the root install
 * has none, and the unit suite tests this file.
 */

import { existsSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';

const TOP_LEVEL = ['LICENSE', 'README.md', 'dist', 'manifest.json', 'node_modules', 'package.json'];

// The same match as scripts/check-doc-versions.sh. A name is needed between the slashes, so a
// URL that ends in "/home/" does not count.
const HOME_PATH = /(?:\/var)?\/home\/([A-Za-z0-9_-]+)\/|\/Users\/[A-Za-z0-9_.-]+\/|[A-Z]:\\Users\\/g;
const HOME_PLACEHOLDERS = ['you', 'user', 'node'];

function holdsHomePath(bytes) {
  // latin1 maps every byte to one character, so a binary file cannot break the match.
  for (const match of bytes.toString('latin1').matchAll(HOME_PATH)) {
    if (!HOME_PLACEHOLDERS.includes(match[1])) return true;
  }
  return false;
}

/** Every path below `dir` that is not a directory, relative to it, with "/" between the parts. */
function listFiles(dir, prefix = '') {
  const files = [];
  for (const entry of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) files.push(...listFiles(dir, rel));
    else files.push({ rel, name: entry.name, isLink: entry.isSymbolicLink() });
  }
  return files;
}

function readObject(dir, name, problems) {
  try {
    const value = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Reported below, with the parsed values that are not an object.
  }
  problems.push(`${name} is missing or is not a JSON object.`);
  return undefined;
}

/** One sentence for each thing wrong with the bundle's content; empty when it is clean. */
export function contentProblems(extensionDir, { checkoutDir }) {
  if (!checkoutDir) throw new Error('contentProblems needs the checkout directory');
  const problems = [];

  const top = readdirSync(extensionDir);
  for (const name of TOP_LEVEL) {
    if (!top.includes(name)) problems.push(`The top level has no ${name}.`);
  }
  for (const name of top) {
    if (!TOP_LEVEL.includes(name)) problems.push(`The top level holds ${name}, which does not belong there.`);
  }

  for (const { rel, name, isLink } of listFiles(extensionDir)) {
    if (name.startsWith('.env') || name === '.npmrc' || name === 'locations.json') {
      problems.push(`${rel} must not ship.`);
    }
    const path = join(extensionDir, rel);
    const bytes = isLink ? Buffer.from(readlinkSync(path)) : readFileSync(path);
    if (bytes.includes(checkoutDir)) {
      problems.push(`${rel} holds the path of the checkout that packed it.`);
    }
    // Dependencies ship their own tests and paths; only our files answer for these two.
    if (!rel.startsWith('node_modules/')) {
      if (name.includes('.test.')) problems.push(`${rel} is a test file.`);
      if (holdsHomePath(bytes)) problems.push(`${rel} holds a home path.`);
    }
  }

  const pkg = readObject(extensionDir, 'package.json', problems);
  const manifest = readObject(extensionDir, 'manifest.json', problems);
  if (pkg) {
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
      if (!existsSync(join(extensionDir, 'node_modules', name, 'package.json'))) {
        problems.push(`The dependency ${name} is not in node_modules.`);
      }
    }
  }
  if (pkg && manifest && (typeof pkg.version !== 'string' || manifest.version !== pkg.version)) {
    problems.push(`The manifest version ${manifest.version} is not the package version ${pkg.version}.`);
  }
  return problems;
}

/** One sentence for each thing that would stop the resolved command from starting as intended. */
export function configProblems(config) {
  if (!config) return ['The manifest resolves to no start command.'];
  const problems = [];
  const check = (label, text) => {
    const left = /\$\{[^}]*\}?/.exec(String(text));
    if (left) problems.push(`${label} still holds ${left[0]} after the settings are filled in.`);
  };
  if (!config.command) problems.push('The start command is missing.');
  else check('The start command', config.command);
  (config.args ?? []).forEach((arg, index) => check(`Argument ${index + 1}`, arg));
  for (const [name, value] of Object.entries(config.env ?? {})) check(name, value);
  return problems;
}

const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;

/** A /bin/sh file that starts the resolved command: smoke-stdio.mjs takes one executable, no arguments. */
export function launcherScript(config) {
  const env = Object.entries(config.env ?? {}).map(([name, value]) => `${name}=${quote(value)}`);
  const command = [config.command, ...(config.args ?? [])].map(quote);
  return `#!/bin/sh\nexec ${['env', ...env, ...command].join(' ')}\n`;
}
