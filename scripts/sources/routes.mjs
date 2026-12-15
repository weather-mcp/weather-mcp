// Lists what the route selector decides at fixed points. Run it with `npm run --silent sources:routes`.
// It reads the clock for the selector timing and nothing else; it makes no request and writes no file.
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { REGISTRY_CONTEXT } from '../../src/sources/references.js';
import { validateRegistry } from '../../src/sources/validate.js';
import { problemsOutput } from './output.mjs';
import { parseRoutesArguments, routeRows, routesOutput } from './routes/report.js';
import { measureSelector } from './routes/scale.js';

const parsed = parseRoutesArguments(process.argv.slice(2));
if (parsed.error !== undefined) {
  process.stderr.write(`${parsed.error}\n`);
  process.exitCode = 2;
} else {
  const problems = validateRegistry(SOURCE_REGISTRY, REGISTRY_CONTEXT);
  if (problems.length > 0) {
    const { text, exitCode } = problemsOutput(problems);
    process.stdout.write(text);
    process.exitCode = exitCode;
  } else {
    const timing = measureSelector(() => performance.now());
    // Not process.exit: it can cut off piped output.
    process.stdout.write(routesOutput(routeRows(SOURCE_REGISTRY, REGISTRY_CONTEXT), timing));
    process.exitCode = 0;
  }
}
