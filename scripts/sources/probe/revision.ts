import { execFileSync } from 'child_process';
import { existsSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * The git commit of the checkout at `root`, or null. Only a checkout of this repository: a copy
 * inside another repository must not report that one's commit.
 */
export function readRevision(root: string = ROOT): string | null {
  if (!existsSync(join(root, '.git'))) return null;
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return /^[0-9a-f]{40}$/.test(head) ? head : null;
  } catch {
    return null;
  }
}
