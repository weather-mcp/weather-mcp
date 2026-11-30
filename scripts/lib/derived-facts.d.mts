/**
 * Hand-maintained declarations for scripts/lib/derived-facts.mjs.
 * Nothing checks this file against the .mjs (the project does not enable allowJs), so a
 * changed export signature there must change this file too.
 */

export type SiteFact = 'tool-count' | 'test-count';
export type CountFormat = 'raw' | 'en-us' | 'badge';

export interface DocSite {
  readonly file: string;
  readonly fact: SiteFact;
  readonly format: CountFormat;
  readonly pattern: RegExp;
}

export interface SiteMatch {
  captured: string;
  start: number;
  end: number;
  line: number;
}

export interface SiteFailure {
  row: DocSite;
  count: number;
  reason: string;
}

export interface CheckRow {
  row: DocSite;
  status: 'ok' | 'failed' | 'skipped';
  line?: number;
  count?: number;
  found?: number | null;
  expected?: number | null;
  reason?: string;
}

export interface SiteReadOptions {
  read?: (file: string) => string;
}

export interface CheckSitesOptions extends SiteReadOptions {
  toolCount?: number;
  testCount?: number | null;
}

export interface WriteSitesOptions extends CheckSitesOptions {
  write?: (file: string, text: string) => void;
}

export function parseToolNames(source: string): string[];
export function toolNames(): string[];
export function parseBasicPreset(source: string): string[];
export function basicPresetNames(): string[];
export function toolCount(): number;
export function testCount(summaryLine: string | undefined): number | null;
export function isRed(summaryLine: string | undefined): boolean;
export function testCountFromReport(report: unknown): number | null;
export const DOC_SITES: readonly DocSite[];
export function renderCount(n: number, format: CountFormat): string;
// The .mjs reads one argument; callers pass the row's format as a second, which it ignores.
export function parseCount(text: string, format?: CountFormat): number | null;
export function siteMatches(source: string, row: { pattern: RegExp }): SiteMatch[];
export function validateSites(options?: SiteReadOptions): { failures: SiteFailure[] };
export function checkSites(options?: CheckSitesOptions): {
  ok: number;
  failed: number;
  skipped: number;
  rows: CheckRow[];
};
export function writeSites(options?: WriteSitesOptions): {
  failures: SiteFailure[];
  changed: string[];
  unchanged: string[];
  counts: Map<string, number>;
};
