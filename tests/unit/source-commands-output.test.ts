import { describe, it, expect } from 'vitest';
import {
  COVERAGE_NOTE,
  coverageOutput,
  parseCoverageArguments,
  parseValidateArguments,
  problemsOutput,
  validateOutput,
} from '../../scripts/sources/output.mjs';
import type { CoverageReportShape, ValidateSummary } from '../../scripts/sources/output.mjs';

const REPORT: CoverageReportShape = {
  schemaVersion: 1,
  rows: [
    { capability: 'forecasts', area: 'global', products: ['alpha'] },
    { capability: 'observations', area: 'CA', products: ['beta', 'gamma'] },
  ],
  partialFiles: ['one.ts'],
  undefinedFiles: [],
  noRequestFiles: ['two.ts', 'three.ts'],
  undefinedFeeds: ['br'],
};

const SUMMARY: ValidateSummary = {
  approved: 3,
  held: 1,
  retired: 0,
  partialFiles: 2,
  undefinedFiles: 5,
  undefinedFeeds: 4,
};

describe('validateOutput', () => {
  it('prints ok and the counts, and exits 0', () => {
    expect(validateOutput([], SUMMARY)).toEqual({
      text: [
        'ok',
        'Products: 3 approved, 1 held, 0 retired',
        'Service files with a partial definition: 2',
        'Service files with no definition: 5',
        'National warning feeds with no definition: 4',
        '',
      ].join('\n'),
      exitCode: 0,
    });
  });

  it('prints one problem on its own line and exits 1', () => {
    expect(validateOutput(['alpha: no evidence'], SUMMARY)).toEqual({ text: 'alpha: no evidence\n', exitCode: 1 });
  });

  it('prints several problems in order and exits 1', () => {
    expect(problemsOutput(['a: one', 'b: two'])).toEqual({ text: 'a: one\nb: two\n', exitCode: 1 });
  });
});

describe('coverageOutput', () => {
  it('prints the text report whole', () => {
    expect(coverageOutput(REPORT, 'text')).toEqual({
      text: [
        'Weather source coverage',
        'This list covers the products that have a definition. It is not the full coverage of the server.',
        '',
        'Defined products by capability and area',
        '  forecasts     global  alpha',
        '  observations  CA      beta, gamma',
        '',
        'Service files with a partial definition (1)',
        '  one.ts',
        '',
        'Service files with no definition (0)',
        '  none',
        '',
        'Service files that send no request (2)',
        '  two.ts',
        '  three.ts',
        '',
        'National warning feeds with no definition (1)',
        '  br',
        '',
      ].join('\n'),
      exitCode: 0,
    });
  });

  it('prints the JSON report whole, with the schema version and the note', () => {
    const { text, exitCode } = coverageOutput(REPORT, 'json');
    expect(exitCode).toBe(0);
    expect(text.endsWith('}\n')).toBe(true);
    expect(JSON.parse(text)).toEqual({
      schemaVersion: 1,
      note: COVERAGE_NOTE,
      rows: REPORT.rows,
      partialFiles: ['one.ts'],
      undefinedFiles: [],
      noRequestFiles: ['two.ts', 'three.ts'],
      undefinedFeeds: ['br'],
    });
    expect(Object.keys(JSON.parse(text))[0]).toBe('schemaVersion');
  });

  it('says in both formats that it is not the full coverage', () => {
    expect(coverageOutput(REPORT, 'text').text).toContain(COVERAGE_NOTE);
    expect(coverageOutput(REPORT, 'json').text).toContain(COVERAGE_NOTE);
  });

  it('prints an empty table as none', () => {
    const { text } = coverageOutput({ ...REPORT, rows: [] }, 'text');
    expect(text).toContain('Defined products by capability and area\n  none\n');
  });
});

describe('argument parsing', () => {
  it.each([
    [[], 'text'],
    [['--format', 'text'], 'text'],
    [['--format', 'json'], 'json'],
  ])('reads %j as %s', (argv, format) => {
    expect(parseCoverageArguments(argv)).toEqual({ format });
  });

  it.each([
    [['--format']],
    [['--format', 'xml']],
    [['--format', 'JSON']],
    [['json']],
    [['--format', 'json', 'extra']],
    [['--unknown']],
  ])('refuses %j with the usage text', argv => {
    expect(parseCoverageArguments(argv)).toEqual({
      error: 'Usage: npm run --silent sources:coverage -- [--format json|text]',
    });
  });

  it('refuses an argument to the validate command', () => {
    expect(parseValidateArguments([])).toEqual({});
    expect(parseValidateArguments(['--fix'])).toEqual({ error: 'Usage: npm run sources:validate' });
  });
});
