/**
 * Hand-maintained declarations for scripts/sources/output.mjs.
 * Nothing checks this file against the .mjs (the project does not enable allowJs), so a
 * changed export signature there must change this file too.
 */

export interface CommandOutput {
  text: string;
  exitCode: number;
}

export interface CoverageReportShape {
  schemaVersion: number;
  rows: readonly { capability: string; area: string; products: readonly string[] }[];
  partialFiles: readonly string[];
  undefinedFiles: readonly string[];
  noRequestFiles: readonly string[];
  undefinedFeeds: readonly string[];
  families?: readonly { family: string; products: readonly string[] }[];
}

export interface ValidateSummary {
  approved: number;
  held: number;
  retired: number;
  partialFiles: number;
  undefinedFiles: number;
  undefinedFeeds: number;
}

export const COVERAGE_NOTE: string;
export const COVERAGE_USAGE: string;
export const VALIDATE_USAGE: string;
export function parseCoverageArguments(argv: readonly string[]): { format: 'json' | 'text' } | { error: string };
export function parseValidateArguments(argv: readonly string[]): { error?: string };
export function problemsOutput(problems: readonly string[]): CommandOutput;
export function validateOutput(problems: readonly string[], summary: ValidateSummary): CommandOutput;
export function coverageOutput(report: CoverageReportShape, format: 'json' | 'text'): CommandOutput;
