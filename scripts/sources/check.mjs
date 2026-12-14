// Asks the live providers whether each weather product still answers. Needs the network.
// Run it with `npm run --silent sources:check -- [--product ID]... [--format text|json]`.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { REGISTRY_CONTEXT } from '../../src/sources/references.js';
import { validateRegistry } from '../../src/sources/validate.js';
import { parseCheckArguments, reportOutput } from './probe/report.js';
import { defaultDeps, runProbes, selectProducts } from './probe/run.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

// Only a checkout of this repository: a copy inside another repository must not report that one's commit.
function readRevision() {
  if (!existsSync(`${ROOT}.git`)) {
    return null;
  }
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return /^[0-9a-f]{40}$/.test(head) ? head : null;
  } catch {
    return null;
  }
}

function refuse(text) {
  process.stderr.write(`${text}\n`);
  process.exitCode = 2;
}

const parsed = parseCheckArguments(process.argv.slice(2));
const problems = validateRegistry(SOURCE_REGISTRY, REGISTRY_CONTEXT);
if ('error' in parsed) {
  refuse(parsed.error);
} else if (problems.length > 0) {
  refuse(problems.join('\n'));
} else {
  const selected = selectProducts(parsed.products, SOURCE_REGISTRY);
  if ('error' in selected) {
    refuse(selected.error);
  } else {
    const report = await runProbes(selected.products, readRevision(), defaultDeps);
    const { text, exitCode } = reportOutput(report, parsed.format);
    // Not process.exit: it can cut off piped output.
    process.stdout.write(text);
    process.exitCode = exitCode;
  }
}
