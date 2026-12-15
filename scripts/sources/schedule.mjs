// Picks the history a scheduled run builds on, and which sources are due. Only `base` uses the network.
// Run it with `npm run --silent sources:schedule -- <command>`; with no command it prints the usage.
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { REGISTRY_CONTEXT } from '../../src/sources/references.js';
import { validateRegistry } from '../../src/sources/validate.js';
import { runSchedule } from './schedule/command.js';

const problems = validateRegistry(SOURCE_REGISTRY, REGISTRY_CONTEXT);
if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exitCode = 2;
} else {
  const { stdout, stderr, exitCode } = await runSchedule(process.argv.slice(2), {
    nowMs: Date.now(),
    variables: process.env,
    fetch: globalThis.fetch,
  });
  // Not process.exit: it can cut off piped output.
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = exitCode;
}
