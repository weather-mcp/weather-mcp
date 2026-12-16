// Previews the issues that the history of `sources:history` asks for, and checks one incident again.
// It sends nothing to an issue tracker. Only `replay` needs the network, for one small check of one source.
// Run it with `npm run --silent sources:incidents -- <command>`; with no command it prints the usage.
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { REGISTRY_CONTEXT } from '../../src/sources/references.js';
import { validateRegistry } from '../../src/sources/validate.js';
import { runIncidents } from './incidents/command.js';

const problems = validateRegistry(SOURCE_REGISTRY, REGISTRY_CONTEXT);
if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exitCode = 2;
} else {
  const { stdout, stderr, exitCode } = await runIncidents(process.argv.slice(2));
  // Not process.exit: it can cut off piped output.
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = exitCode;
}
