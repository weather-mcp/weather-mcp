// Checks the weather source registry. Run it with `npm run sources:validate`.
import { coverageReport } from '../../src/sources/indexes.js';
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { REGISTRY_CONTEXT } from '../../src/sources/references.js';
import { validateRegistry } from '../../src/sources/validate.js';
import { parseValidateArguments, validateOutput } from './output.mjs';

const parsed = parseValidateArguments(process.argv.slice(2));
if (parsed.error !== undefined) {
  process.stderr.write(`${parsed.error}\n`);
  process.exitCode = 2;
} else {
  const count = state => SOURCE_REGISTRY.products.filter(product => product.approval.state === state).length;
  const report = coverageReport(SOURCE_REGISTRY, REGISTRY_CONTEXT);
  const { text, exitCode } = validateOutput(validateRegistry(SOURCE_REGISTRY, REGISTRY_CONTEXT), {
    approved: count('approved'),
    held: count('held'),
    retired: count('retired'),
    partialFiles: report.partialFiles.length,
    undefinedFiles: report.undefinedFiles.length,
    undefinedFeeds: report.undefinedFeeds.length,
  });
  // Not process.exit: it can cut off piped output.
  process.stdout.write(text);
  process.exitCode = exitCode;
}
