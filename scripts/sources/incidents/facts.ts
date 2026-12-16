import type { ProbeId, SourceProductId } from '../../../src/sources/schema.js';
import { meaningOf } from '../history/policy.js';
import type { FailureClass, HistorySeries, HistoryState, TransitionIncident } from '../history/schema.js';
import type { ProbeReason, ProbeScope } from '../probe/report.js';

/** What a history says about its incidents: the open ones, and how an ended one ended. Pure. */

/** The newest failed check that counted. A check that a widespread failure held back does not count. */
export interface CountedProblem {
  readonly at: string;
  readonly reason: ProbeReason;
  readonly probe: ProbeId;
  /** The commit of the run that made it, or null when it is not on record. */
  readonly revision: string | null;
}

export interface OpenIncident {
  readonly product: SourceProductId;
  readonly id: string;
  readonly class: FailureClass;
  readonly since: string;
  readonly openedAt: string;
  readonly problemChecks: number;
  readonly lastHealthyAt: string | null;
  readonly previous: string | null;
  readonly scope: ProbeScope;
  readonly probeVersion: number;
  readonly last: CountedProblem | null;
  /** The other incidents that opened in the same run, on the same host and with the same class. */
  readonly openedTogether: readonly string[];
}

export const INCIDENT_ENDINGS = ['recovered', 'superseded', 'expired'] as const;
export type IncidentEnding = (typeof INCIDENT_ENDINGS)[number];

export interface EndedIncidentFacts {
  readonly how: IncidentEnding;
  readonly at: string;
  readonly incident: TransitionIncident;
  readonly lastFailureAt: string | null;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isProblem = (reason: ProbeReason): boolean => {
  const meaning = meaningOf(reason);
  return meaning !== 'healthy' && meaning !== 'no-evidence';
};

/** From `since`, and before `end` when there is one. */
function newestProblem(
  state: HistoryState,
  series: readonly HistorySeries[],
  since: string,
  end: string | null
): CountedProblem | null {
  const newest = series
    .flatMap(one => one.results)
    .filter(one => !one.held && isProblem(one.reason) && one.at >= since && (end === null || one.at < end))
    .reduce<HistorySeries['results'][number] | null>((best, one) => (best === null || one.at > best.at ? one : best), null);
  if (newest === null) return null;
  // Runs and results are cut apart, so the run of a kept result can be gone.
  const run = state.runs.find(one => one.startedAt === newest.at);
  return { at: newest.at, reason: newest.reason, probe: newest.probe, revision: run?.revision ?? null };
}

function openedWith(state: HistoryState, id: string): readonly string[] {
  for (const change of state.transitions) {
    if (change.type === 'opened' && change.incidents.some(one => one.id === id)) {
      return change.incidents.map(one => one.id).filter(other => other !== id);
    }
  }
  return [];
}

/**
 * Over every series, not only the newest of a product: a stored history may hold an incident in an
 * older one. Oldest opening first.
 */
export function openIncidents(state: HistoryState): readonly OpenIncident[] {
  return state.series
    .flatMap((series): OpenIncident[] => {
      const { incident, problem } = series;
      if (incident === null || problem === null) return [];
      return [
        {
          product: series.product,
          id: incident.id,
          class: incident.class,
          since: problem.since,
          openedAt: incident.openedAt,
          problemChecks: problem.count,
          lastHealthyAt: series.lastHealthyAt,
          previous: incident.previous,
          scope: series.scope,
          probeVersion: series.probeVersion,
          last: newestProblem(state, [series], problem.since, null),
          openedTogether: openedWith(state, incident.id),
        },
      ];
    })
    .sort((a, b) => byText(a.openedAt, b.openedAt) || byText(a.product, b.product) || byText(a.id, b.id));
}

const isEnding = (type: string): type is IncidentEnding => (INCIDENT_ENDINGS as readonly string[]).includes(type);

/** The newest ending of an incident, or null when the history has none. Null never proves that it is open. */
export function endingOf(state: HistoryState, id: string): EndedIncidentFacts | null {
  for (let index = state.transitions.length - 1; index >= 0; index -= 1) {
    const change = state.transitions[index];
    if (change === undefined || !isEnding(change.type) || !('incidents' in change)) continue;
    const incident = change.incidents.find(one => one.id === id);
    if (incident === undefined) continue;
    const series = state.series.filter(one => one.product === incident.product);
    return {
      how: change.type,
      at: change.at,
      incident,
      lastFailureAt: newestProblem(state, series, incident.since, change.at)?.at ?? null,
    };
  }
  return null;
}

/** The start of every run that the history holds, also of a run that was cut while a result of it stayed. */
export function recordedStarts(state: HistoryState): ReadonlySet<string> {
  return new Set([
    ...state.runs.map(run => run.startedAt),
    ...state.series.flatMap(series => series.results.map(result => result.at)),
  ]);
}
