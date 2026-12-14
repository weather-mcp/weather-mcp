// Lists the weather source registry by capability and area. Run it with
// `npm run --silent sources:coverage -- [--format json]`.
import { coverageReport } from '../../src/sources/indexes.js';
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { REGISTRY_CONTEXT } from '../../src/sources/references.js';
import { validateRegistry } from '../../src/sources/validate.js';
import { coverageOutput, parseCoverageArguments, problemsOutput } from './output.mjs';

const parsed = parseCoverageArguments(process.argv.slice(2));
if (parsed.error !== undefined) {
  process.stderr.write(`${parsed.error}\n`);
  process.exitCode = 2;
} else {
  const problems = validateRegistry(SOURCE_REGISTRY, REGISTRY_CONTEXT);
  const { text, exitCode } =
    problems.length > 0
      ? problemsOutput(problems)
      : coverageOutput(coverageReport(SOURCE_REGISTRY, REGISTRY_CONTEXT), parsed.format);
  // Not process.exit: it can cut off piped output.
  process.stdout.write(text);
  process.exitCode = exitCode;
}
