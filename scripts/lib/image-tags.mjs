/**
 * Chooses the container image tags for a release tag. publish.yml runs it before the push.
 *
 * `latest` moves only forward: a re-run of an old release must not give every user of
 * `latest` an old server.
 *
 * Command: git ls-remote --tags --refs origin 'v*' | node scripts/lib/image-tags.mjs vX.Y.Z
 * It prints one full image name per line. Exit: 0 printed, 1 refused, 2 wrong usage.
 */

import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const IMAGE = 'ghcr.io/weather-mcp/weather-mcp';

const NUMBER = '(0|[1-9]\\d*)';
const RELEASE = new RegExp(`^v${NUMBER}\\.${NUMBER}\\.${NUMBER}(-[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`);

/** The three numbers of a plain vX.Y.Z tag, or null for any other name. */
function plainVersion(name) {
  const match = RELEASE.exec(name);
  return match && match[4] === undefined ? match.slice(1, 4).map(Number) : null;
}

function isHigher(a, b) {
  const at = a.findIndex((part, i) => part !== b[i]);
  return at !== -1 && a[at] > b[at];
}

/**
 * The image tags for `tag`, given every tag name in the repository.
 * @param {string} tag
 * @param {readonly string[]} allTags
 * @returns {string[]} the version, then `latest` when no plain release in the list is higher
 */
export function imageTags(tag, allTags) {
  if (!RELEASE.test(tag)) {
    throw new Error(`not a release tag (expected vX.Y.Z): ${JSON.stringify(tag)}`);
  }
  // An empty or failed list must not read as "nothing is higher".
  if (!allTags.includes(tag)) {
    throw new Error(`the tag list (${allTags.length} read) does not hold ${tag}`);
  }
  const version = tag.slice(1);
  const own = plainVersion(tag);
  if (own === null) return [version];
  const overtaken = allTags.some((name) => {
    const other = plainVersion(name);
    return other !== null && isHigher(other, own);
  });
  return overtaken ? [version] : [version, 'latest'];
}

/**
 * The tag names in `git ls-remote --tags --refs` output. Other lines are ignored.
 * @param {string} text
 * @returns {string[]}
 */
export function parseRemoteTags(text) {
  return text.split(/\r?\n/).flatMap((line) => {
    const match = /^[0-9a-f]+\trefs\/tags\/(.+)$/.exec(line);
    return match ? [match[1]] : [];
  });
}

// Guarded so that an import never runs the command.
const isMain = process.argv[1] !== undefined
  && fileURLToPath(import.meta.url) === resolve(process.argv[1]);

if (isMain) {
  const args = process.argv.slice(2);
  if (args.length !== 1) {
    process.stderr.write("usage: git ls-remote --tags --refs origin 'v*' | node scripts/lib/image-tags.mjs TAG\n");
    process.exit(2);
  }
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk;
  try {
    const names = imageTags(args[0], parseRemoteTags(text)).map((name) => `${IMAGE}:${name}\n`);
    process.stdout.write(names.join(''));
  } catch (err) {
    process.stderr.write(`image-tags: ${err.message}\n`);
    process.exitCode = 1;
  }
}
