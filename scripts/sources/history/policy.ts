import type { SourceProductId } from '../../../src/sources/schema.js';
import { OUTCOME_OF_REASON } from '../probe/report.js';
import type { ProbeReason } from '../probe/report.js';
import type { FailureClass } from './schema.js';

/** What each check result means for the history, and when an incident opens and ends. Pure. */

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A new probe reason lands here, and fails the typecheck until it has a class or is left out. */
export type ProblemReason = Exclude<
  ProbeReason,
  'ok' | 'quiet-index' | 'rate-limited' | 'no-host-answered' | 'host-rate-limited' | 'run-limit'
>;

export const CLASS_OF_REASON: Readonly<Record<ProblemReason, FailureClass>> = {
  timeout: 'unreachable',
  'connection-failed': 'unreachable',
  'server-error': 'unreachable',
  'http-refused': 'refused',
  redirected: 'refused',
  'unexpected-host': 'refused',
  'unusable-body': 'contract',
  'too-large': 'contract',
  'no-usable-reading': 'no-data',
  'stale-data': 'no-data',
  'partial-answer': 'partial',
  'internal-error': 'check-fault',
};

const isProblem = (reason: ProbeReason): reason is ProblemReason => Object.hasOwn(CLASS_OF_REASON, reason);

/** A problem means its class. `no-evidence` changes no count and no clock. */
export function meaningOf(reason: ProbeReason): FailureClass | 'healthy' | 'no-evidence' {
  if (isProblem(reason)) return CLASS_OF_REASON[reason];
  return OUTCOME_OF_REASON[reason] === 'healthy' ? 'healthy' : 'no-evidence';
}

/** Both are the least that opens an incident: problem checks in a row, and the time they span. */
export interface OpeningRule {
  readonly checks: number;
  readonly spanMs: number;
}

export interface Thresholds {
  /** For problems of any class. */
  readonly open: OpeningRule;
  /** For an unbroken run of class `contract`. */
  readonly openContract: OpeningRule;
  /** Healthy checks in a row that end an incident. */
  readonly healthyChecksToEnd: number;
  /** A new incident names the one before it if that ended less than this before. */
  readonly relapseMs: number;
}

export type PolicyOverrides = Readonly<Partial<Record<SourceProductId, Partial<Thresholds>>>>;

const ORDINARY: OpeningRule = { checks: 3, spanMs: DAY_MS };
const FAST: OpeningRule = { checks: 2, spanMs: HOUR_MS };

export const POLICY_OVERRIDES: PolicyOverrides = {};

/** After a longer gap with no evidence, a problem that has no incident starts again from zero. */
export const SILENCE_MS = 36 * HOUR_MS;

/** Evidence from fewer hosts cannot show whether a failure is widespread. */
export const WIDESPREAD_MIN_HOSTS = 3;

/** How far in the future a report may start. */
export const MAX_FUTURE_MS = 5 * MINUTE_MS;

export function thresholdsFor(
  product: SourceProductId,
  isWarning: boolean,
  overrides: PolicyOverrides = POLICY_OVERRIDES
): Thresholds {
  return {
    open: isWarning ? FAST : ORDINARY,
    openContract: FAST,
    healthyChecksToEnd: 2,
    relapseMs: 7 * DAY_MS,
    ...(Object.hasOwn(overrides, product) ? overrides[product] : undefined),
  };
}
