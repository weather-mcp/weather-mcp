import type { ProbeId } from '../../../src/sources/schema.js';
import { meaningOf } from '../history/policy.js';
import type { CheckedReport, FailureClass } from '../history/schema.js';
import type { ProbeScope } from '../probe/report.js';
import type { OpenIncident } from './facts.js';

/**
 * What an open incident and a check from a second place mean together. Pure. The word describes the
 * two checks and nothing more: it never ends an incident, and opening one never waits for it.
 */

export const CHECK_WORDS = ['mixed', 'corroborated', 'different', 'unverified'] as const;
export type CheckWord = (typeof CHECK_WORDS)[number];

export const UNVERIFIED_REASONS = [
  'no-second-check',
  'no-evidence',
  'other-probe',
  'other-revision',
  'too-far-apart',
] as const;
export type UnverifiedReason = (typeof UNVERIFIED_REASONS)[number];

/** What the person who ran the second check says about its network. Nothing here can find it out. */
export const NETWORKS = ['separate', 'shared', 'unknown'] as const;
export type Network = (typeof NETWORKS)[number];

/** Two of the 6-hour check intervals. Something exactly this far apart is compared. */
export const MAX_APART_MS = 12 * 60 * 60 * 1000;

export interface SecondCheck {
  readonly report: CheckedReport;
  readonly network: Network;
}

export type Comparison =
  | { readonly word: 'mixed' | 'corroborated'; readonly at: string; readonly network: Network }
  | { readonly word: 'different'; readonly at: string; readonly network: Network; readonly class: FailureClass }
  | { readonly word: 'unverified'; readonly reason: 'no-second-check' }
  | {
      readonly word: 'unverified';
      readonly reason: Exclude<UnverifiedReason, 'no-second-check'>;
      readonly at: string;
    };

/** How a check is made, known before it runs. */
export interface CheckSetup {
  readonly probe: ProbeId;
  readonly probeVersion: number;
  readonly scope: ProbeScope;
  readonly revision: string | null;
  readonly at: string;
}

/** Why a check made this way could not be compared with the last failure, whatever it found. */
export function notComparable(
  incident: OpenIncident,
  setup: CheckSetup
): 'other-probe' | 'other-revision' | 'too-far-apart' | null {
  const { last } = incident;
  if (
    setup.scope !== incident.scope ||
    setup.probeVersion !== incident.probeVersion ||
    (last !== null && setup.probe !== last.probe)
  ) {
    return 'other-probe';
  }
  // With no failure on record there is no commit either, so `too-far-apart` names that case better.
  if (last === null) return 'too-far-apart';
  if (setup.revision === null || setup.revision !== last.revision) return 'other-revision';
  return Math.abs(Date.parse(setup.at) - Date.parse(last.at)) > MAX_APART_MS ? 'too-far-apart' : null;
}

/** `recorded` holds the start of each run in the history: a report must not be a second check of itself. */
export function compareChecks(
  incident: OpenIncident,
  second: SecondCheck | null,
  recorded: ReadonlySet<string>
): Comparison {
  const result = second?.report.results.find(one => one.product === incident.product);
  if (second === null || result === undefined || recorded.has(second.report.startedAt)) {
    return { word: 'unverified', reason: 'no-second-check' };
  }
  const { report, network } = second;
  const at = report.startedAt;
  const meaning = meaningOf(result.reason);
  if (meaning === 'no-evidence') return { word: 'unverified', reason: 'no-evidence', at };
  const reason = notComparable(incident, { ...result, revision: report.revision, at });
  if (reason !== null) return { word: 'unverified', reason, at };
  if (meaning === 'healthy') return { word: 'mixed', at, network };
  return meaning === incident.class
    ? { word: 'corroborated', at, network }
    : { word: 'different', at, network, class: meaning };
}
