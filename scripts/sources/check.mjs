// Asks the live providers whether each weather product still answers. Needs the network.
// Run it with `npm run --silent sources:check -- [--product ID]... [--format text|json]`.
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { REGISTRY_CONTEXT } from '../../src/sources/references.js';
import { validateRegistry } from '../../src/sources/validate.js';
import { parseCheckArguments, reportOutput } from './probe/report.js';
import { readRevision } from './probe/revision.js';
import { defaultDeps, runProbes, selectProducts } from './probe/run.js';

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
