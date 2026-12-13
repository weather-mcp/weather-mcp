/**
 * Checks an unpacked bundle, resolves its start command with no user settings, and writes a
 * launcher for it. Needs the packer installed in this folder.
 * Command: node tools/mcpb/resolve.mjs <extension-dir> <launcher-file> <checkout-dir>
 * Exit 1: a problem, each on stderr, and no launcher. Exit 2: wrong usage.
 */

import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { getMcpConfigForManifest } from '@anthropic-ai/mcpb/node';
import { configProblems, contentProblems, launcherScript } from './checks.mjs';

const [extensionDir, launcherFile, checkoutDir] = process.argv.slice(2);
if (process.argv.length !== 5 || !extensionDir || !launcherFile || !checkoutDir) {
  process.stderr.write('usage: node tools/mcpb/resolve.mjs <extension-dir> <launcher-file> <checkout-dir>\n');
  process.exit(2);
}

function finish(problems) {
  for (const problem of problems) process.stderr.write(`smoke-mcpb: ${problem}\n`);
  if (problems.length > 0) process.exit(1);
}

const problems = contentProblems(extensionDir, { checkoutDir });

let manifest;
try {
  manifest = JSON.parse(readFileSync(join(extensionDir, 'manifest.json'), 'utf8')) ?? {};
} catch {
  finish(problems); // contentProblems has named the manifest.
}

const config = await getMcpConfigForManifest({
  manifest,
  extensionPath: extensionDir,
  systemDirs: {}, // Our manifest uses none, so a ${HOME} in it is left over and refused.
  userConfig: {},
  pathSeparator: sep,
});
finish([...problems, ...configProblems(config)]);

writeFileSync(launcherFile, launcherScript(config));
chmodSync(launcherFile, 0o755);
