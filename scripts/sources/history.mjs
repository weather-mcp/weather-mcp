// Keeps a health history of the weather sources from the reports of `sources:check`. Needs no network.
// Run it with `npm run --silent sources:history -- <command>`; with no command it prints the usage.
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { REGISTRY_CONTEXT } from '../../src/sources/references.js';
import { validateRegistry } from '../../src/sources/validate.js';
import { runHistory } from './history/command.js';

const problems = validateRegistry(SOURCE_REGISTRY, REGISTRY_CONTEXT);
if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exitCode = 2;
} else {
  const { stdout, stderr, exitCode } = runHistory(process.argv.slice(2));
  // Not process.exit: it can cut off piped output.
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = exitCode;
}
