// Previews, or with --write writes, the review files for a candidate weather source. Needs no network.
// Run it with `npm run --silent sources:add -- <input.json> [--out DIR] [--write]`.
import { fileURLToPath } from 'node:url';
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { REGISTRY_CONTEXT } from '../../src/sources/references.js';
import { validateRegistry } from '../../src/sources/validate.js';
import { runAdd } from './scaffold/command.js';

const problems = validateRegistry(SOURCE_REGISTRY, REGISTRY_CONTEXT);
if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exitCode = 2;
} else {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const { stdout, stderr, exitCode } = runAdd(process.argv.slice(2), { root, cwd: process.cwd() });
  // Not process.exit: it can cut off piped output.
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = exitCode;
}
