import type { ProbeId, SourceProductId } from '../../../src/sources/schema.js';

/**
 * The result of a source check: its types, its closed word lists, the command's arguments and its
 * output. Pure.
 *
 * Every string in a report is a product or probe ID, a word from a list here, a time or a git
 * hash. No field can hold an upstream message, a URL or a place.
 */

export const PROBE_REPORT_VERSION = 1;

export const PROBE_OUTCOMES = ['healthy', 'degraded', 'failed', 'rate-limited', 'unverified'] as const;
export type ProbeOutcome = (typeof PROBE_OUTCOMES)[number];

export const PROBE_REASONS = [
  'ok',
  'quiet-index',
  'partial-answer',
  'unusable-body',
  'no-usable-reading',
  'stale-data',
  'too-large',
  'redirected',
  'http-refused',
  'server-error',
  'timeout',
  'connection-failed',
  'unexpected-host',
  'internal-error',
  'rate-limited',
  'no-host-answered',
  'host-rate-limited',
  'run-limit',
] as const;
export type ProbeReason = (typeof PROBE_REASONS)[number];

/** `index-only`: the list of warnings was read, and no warning document was opened. */
export const PROBE_SCOPES = ['sample', 'file', 'point', 'index-only'] as const;
export type ProbeScope = (typeof PROBE_SCOPES)[number];

/** Each reason belongs to one outcome, so the two can never disagree. */
export const OUTCOME_OF_REASON: Readonly<Record<ProbeReason, ProbeOutcome>> = {
  ok: 'healthy',
  'quiet-index': 'healthy',
  'partial-answer': 'degraded',
  'unusable-body': 'failed',
  'no-usable-reading': 'failed',
  'stale-data': 'failed',
  'too-large': 'failed',
  redirected: 'failed',
  'http-refused': 'failed',
  'server-error': 'failed',
  timeout: 'failed',
  'connection-failed': 'failed',
  'unexpected-host': 'failed',
  'internal-error': 'failed',
  'rate-limited': 'rate-limited',
  'no-host-answered': 'unverified',
  'host-rate-limited': 'unverified',
  'run-limit': 'unverified',
};

export interface ProbeResult {
  readonly product: SourceProductId;
  readonly probe: ProbeId;
  /** Goes up when the probe's input or rule changes, so old and new results are never compared. */
  readonly probeVersion: number;
  readonly scope: ProbeScope;
  readonly outcome: ProbeOutcome;
  readonly reason: ProbeReason;
  readonly httpStatus: number | null;
  readonly retryAfterSeconds: number | null;
  readonly requests: number;
  readonly elapsedMs: number;
  /** UTC */
  readonly checkedAt: string;
  /** Set only for a probe that asks at several places. */
  readonly sample: { readonly asked: number; readonly usable: number } | null;
  readonly dataAgeMinutes: number | null;
}

export interface ProbeReport {
  readonly reportVersion: typeof PROBE_REPORT_VERSION;
  /** The git commit, or null outside a checkout. */
  readonly revision: string | null;
  /** UTC */
  readonly startedAt: string;
  readonly elapsedMs: number;
  readonly results: readonly ProbeResult[];
}

export type ReportFormat = 'text' | 'json';

export const CHECK_USAGE = 'Usage: npm run --silent sources:check -- [--product ID]... [--format text|json]';

/** Products come back as typed: whoever selects them resolves aliases and repeats. */
export function parseCheckArguments(
  argv: readonly string[]
): { products: readonly string[]; format: ReportFormat } | { error: string } {
  const products: string[] = [];
  let format: ReportFormat = 'text';
  for (let i = 0; i < argv.length; i += 2) {
    const value = argv[i + 1];
    if (argv[i] === '--product' && value !== undefined && value !== '' && !value.startsWith('-')) {
      products.push(value);
    } else if (argv[i] === '--format' && (value === 'text' || value === 'json')) {
      format = value;
    } else {
      return { error: CHECK_USAGE };
    }
  }
  return { products, format };
}

const REASON_TEXT: Readonly<Record<ProbeReason, string | null>> = {
  ok: null,
  'quiet-index': 'The warning list answered and is empty.',
  'partial-answer': 'Part of what the check asked for was usable, and part was not.',
  'unusable-body': 'The source answered, but not in the form that the server reads.',
  'no-usable-reading': 'The source answered, but with no value that the server would use.',
  'stale-data': 'The source answered, but its data is too old or is for the wrong day.',
  'too-large': 'The answer was larger than the server accepts.',
  redirected: 'The source sent a redirect, and the server does not follow one.',
  'http-refused': 'The source refused the request.',
  'server-error': 'The source reported a fault of its own.',
  timeout: 'The source did not finish its answer in time.',
  'connection-failed': 'The connection failed, or it broke before the answer was complete.',
  'unexpected-host': "The server sent a request to a host that is not in the product's definition.",
  'internal-error': 'The code in this repository failed. This is not a fault of the source.',
  'rate-limited': 'The source said that it had received too many requests.',
  'no-host-answered': 'No source answered in this run, so the fault can be in your own network.',
  'host-rate-limited': 'Not checked, because this host had already said that it had too many requests.',
  'run-limit': 'Not checked, because the run had reached its time limit.',
};

const counted = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

function resultLines(result: ProbeResult, outcomeWidth: number, productWidth: number): string[] {
  const facts = [
    result.reason,
    result.httpStatus === null ? 'no HTTP status' : `HTTP ${result.httpStatus}`,
    counted(result.requests, 'request'),
  ];
  if (result.dataAgeMinutes !== null) facts.push(`data ${counted(result.dataAgeMinutes, 'minute')} old`);
  if (result.sample !== null) facts.push(`${result.sample.usable} of ${counted(result.sample.asked, 'place')} usable`);
  if (result.scope === 'index-only') facts.push('index only, no warning opened');

  const lines = [`${result.outcome.padEnd(outcomeWidth)}  ${result.product.padEnd(productWidth)}  ${facts.join(', ')}`];
  const explanation = REASON_TEXT[result.reason];
  if (explanation !== null) lines.push(`  ${explanation}`);
  if (result.outcome !== 'healthy') {
    const wait =
      result.retryAfterSeconds === null ? '' : `Wait at least ${counted(result.retryAfterSeconds, 'second')}. `;
    lines.push(`  ${wait}To check it again: npm run sources:check -- --product ${result.product}`);
  }
  return lines;
}

function reportText(report: ProbeReport): string {
  const { results } = report;
  const outcomeWidth = Math.max(0, ...results.map(result => result.outcome.length));
  const productWidth = Math.max(0, ...results.map(result => result.product.length));
  const healthy = results.filter(result => result.outcome === 'healthy').length;
  return [
    'Weather source check',
    `Started ${report.startedAt}, took ${(report.elapsedMs / 1000).toFixed(1)} s, ` +
      `git commit ${report.revision ?? 'not known'}`,
    '',
    ...results.flatMap(result => resultLines(result, outcomeWidth, productWidth)),
    '',
    `Healthy: ${healthy} of ${results.length}`,
  ].join('\n');
}

/** Exit code 0 only when every product is healthy. A report with no result proves nothing, so it is 1. */
export function reportOutput(report: ProbeReport, format: ReportFormat): { text: string; exitCode: 0 | 1 } {
  const allHealthy = report.results.length > 0 && report.results.every(result => result.outcome === 'healthy');
  const body = format === 'json' ? JSON.stringify(report, null, 2) : reportText(report);
  return { text: `${body}\n`, exitCode: allHealthy ? 0 : 1 };
}
