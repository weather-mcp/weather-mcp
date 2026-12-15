/**
 * Text, JSON and exit codes for the two source commands. Pure: no I/O, no clock, so the
 * same input always gives the same bytes.
 */

export const COVERAGE_NOTE =
  'This list covers the products that have a definition. It is not the full coverage of the server.';

export const COVERAGE_USAGE = 'Usage: npm run --silent sources:coverage -- [--format json|text]';
export const VALIDATE_USAGE = 'Usage: npm run sources:validate';

/** `{ format }` for good arguments, `{ error }` (the usage text) for bad ones. */
export function parseCoverageArguments(argv) {
  if (argv.length === 0) {
    return { format: 'text' };
  }
  if (argv.length === 2 && argv[0] === '--format' && (argv[1] === 'json' || argv[1] === 'text')) {
    return { format: argv[1] };
  }
  return { error: COVERAGE_USAGE };
}

export function parseValidateArguments(argv) {
  return argv.length === 0 ? {} : { error: VALIDATE_USAGE };
}

/** Problems go out one per line. */
export function problemsOutput(problems) {
  return { text: `${problems.join('\n')}\n`, exitCode: 1 };
}

/** `summary`: { approved, held, retired, partialFiles, undefinedFiles, undefinedFeeds } as counts. */
export function validateOutput(problems, summary) {
  if (problems.length > 0) {
    return problemsOutput(problems);
  }
  const lines = [
    'ok',
    `Products: ${summary.approved} approved, ${summary.held} held, ${summary.retired} retired`,
    `Service files with a partial definition: ${summary.partialFiles}`,
    `Service files with no definition: ${summary.undefinedFiles}`,
    `National warning feeds with no definition: ${summary.undefinedFeeds}`,
  ];
  return { text: `${lines.join('\n')}\n`, exitCode: 0 };
}

function listSection(title, items) {
  return [`${title} (${items.length})`, ...(items.length === 0 ? ['  none'] : items.map(item => `  ${item}`))];
}

// Only a report that carries `families` gets the section, so an older report prints as before.
function familySection(families) {
  if (families === undefined) {
    return [];
  }
  const widest = Math.max(0, ...families.map(row => row.family.length));
  const rows =
    families.length === 0 ? ['  none'] : families.map(row => `  ${row.family.padEnd(widest)}  ${row.products.join(', ')}`);
  return ['', `Products by adapter family (${families.length})`, ...rows];
}

function coverageText(report) {
  // Columns line up so a reader can scan by capability.
  const widest = pick => Math.max(...report.rows.map(row => pick(row).length));
  const rows =
    report.rows.length === 0
      ? ['  none']
      : report.rows.map(
          row =>
            `  ${row.capability.padEnd(widest(r => r.capability))}  ${row.area.padEnd(widest(r => r.area))}  ` +
            row.products.join(', ')
        );
  return [
    'Weather source coverage',
    COVERAGE_NOTE,
    '',
    'Defined products by capability and area',
    ...rows,
    ...familySection(report.families),
    '',
    ...listSection('Service files with a partial definition', report.partialFiles),
    '',
    ...listSection('Service files with no definition', report.undefinedFiles),
    '',
    ...listSection('Service files that send no request', report.noRequestFiles),
    '',
    ...listSection('National warning feeds with no definition', report.undefinedFeeds),
  ].join('\n');
}

export function coverageOutput(report, format) {
  if (format === 'json') {
    const document = { schemaVersion: report.schemaVersion, note: COVERAGE_NOTE, ...report };
    return { text: `${JSON.stringify(document, null, 2)}\n`, exitCode: 0 };
  }
  return { text: `${coverageText(report)}\n`, exitCode: 0 };
}
