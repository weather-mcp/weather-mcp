import type { SourceProductId } from '../../../src/sources/schema.js';
import { OUTCOME_OF_REASON } from '../probe/report.js';
import { MAX_FUTURE_MS, SILENCE_MS, WIDESPREAD_MIN_HOSTS, meaningOf, thresholdsFor } from './policy.js';
import type { PolicyOverrides, Thresholds } from './policy.js';
import { MAX_RESULTS_PER_SERIES, MAX_RUNS, MAX_TRANSITIONS, RETENTION_MS, incidentId, isRunName } from './schema.js';
import type {
  CheckedReport,
  CheckedResult,
  FailureClass,
  HistoryRun,
  HistorySeries,
  HistoryState,
  HistoryTransition,
  RunDiagnosis,
  SeriesProblem,
  TransitionIncident,
  WidespreadState,
} from './schema.js';

/**
 * One check report applied to a history: the next state and the changes it proposes. Pure. The
 * input is never changed. After the first step, the only clock is the run's `startedAt`.
 */

/** What the rules need to know of a product that a probe checks. */
export interface ProductFacts {
  /** The host that the probe asks. */
  readonly host: string;
  /** Its registry capability is `warnings`. */
  readonly isWarning: boolean;
}

export interface RunFacts {
  readonly id: string;
  readonly runner: string;
  readonly products: ReadonlyMap<SourceProductId, ProductFacts>;
  readonly overrides?: PolicyOverrides;
}

/**
 * `older`: the report started before the newest run. `same-start`: at the same time, under another
 * ID. `future`: more than 5 minutes after the real clock. `unknown-product`: no facts for one of
 * its products. `bad-run-name`: the run ID or the runner does not match the name pattern.
 */
export const REFUSALS = ['older', 'same-start', 'future', 'unknown-product', 'bad-run-name'] as const;
export type Refusal = (typeof REFUSALS)[number];

export type AdvanceOutcome =
  | {
      readonly kind: 'advanced';
      readonly state: HistoryState;
      /** The changes this run proposes, in the order they were added to the state. */
      readonly transitions: readonly HistoryTransition[];
    }
  | { readonly kind: 'already-recorded' }
  | { readonly kind: 'refused'; readonly reason: Refusal };

interface Checked {
  readonly result: CheckedResult;
  readonly facts: ProductFacts;
}

interface Clock {
  readonly at: string;
  readonly ms: number;
  readonly runId: string;
}

interface Diagnosis {
  readonly diagnosis: RunDiagnosis | null;
  readonly evidenceHosts: number;
  /** In product order. */
  readonly problemProducts: readonly SourceProductId[];
}

interface Opened {
  readonly host: string;
  readonly incident: TransitionIncident;
}

/** What one run proposes, kept apart by kind so they can be put in the settled order. */
interface Changes {
  readonly byProduct: HistoryTransition[];
  readonly opened: Opened[];
}

const msOf = (time: string): number => Date.parse(time);

/** Code-unit order, so the same input always gives the same bytes. */
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const bySeriesKey = (a: HistorySeries, b: HistorySeries): number =>
  byText(a.product, b.product) || byText(a.scope, b.scope) || a.probeVersion - b.probeVersion;

/** Exactly 90 days old is kept. */
const isPastRetention = (time: string, clock: Clock): boolean => clock.ms - msOf(time) > RETENTION_MS;

const hasKeyOf = (series: HistorySeries, result: CheckedResult): boolean =>
  series.product === result.product && series.scope === result.scope && series.probeVersion === result.probeVersion;

/** A read state has a problem beside every incident. */
function problemOf(series: HistorySeries): SeriesProblem {
  if (series.problem === null) throw new Error('A series has an incident but no problem.');
  return series.problem;
}

/** The incident of a series as a transition lists it. */
function endingOf(series: HistorySeries): TransitionIncident | null {
  if (series.incident === null) return null;
  return {
    product: series.product,
    id: series.incident.id,
    class: series.incident.class,
    since: problemOf(series).since,
    previous: series.incident.previous,
  };
}

function checkRun(
  state: HistoryState,
  report: CheckedReport,
  run: RunFacts,
  nowMs: number
): Refusal | 'already-recorded' | readonly Checked[] {
  // The names first, so a bad name gives the same answer whether or not the run is known.
  if (!isRunName(run.id) || !isRunName(run.runner)) return 'bad-run-name';
  if (state.runs.some(known => known.id === run.id)) return 'already-recorded';
  const startMs = msOf(report.startedAt);
  if (startMs > nowMs + MAX_FUTURE_MS) return 'future';
  // The run list is bounded, so a known ID can be gone from it. Such a report started before the
  // newest run that is kept, so it is refused here and can never count twice.
  const newest = state.runs[state.runs.length - 1];
  if (newest !== undefined && startMs < msOf(newest.startedAt)) return 'older';
  // Otherwise one report recorded under two IDs would count twice.
  if (newest !== undefined && startMs === msOf(newest.startedAt)) return 'same-start';
  const checked: Checked[] = [];
  for (const result of report.results) {
    const facts = run.products.get(result.product);
    if (facts === undefined) return 'unknown-product';
    checked.push({ result, facts });
  }
  return checked.sort((a, b) => byText(a.result.product, b.result.product));
}

function expire(
  series: readonly HistorySeries[],
  clock: Clock
): { kept: HistorySeries[]; ended: TransitionIncident[] } {
  const kept: HistorySeries[] = [];
  const ended: TransitionIncident[] = [];
  for (const one of series) {
    if (!isPastRetention(one.lastRunAt, clock)) {
      kept.push(one);
      continue;
    }
    const ending = endingOf(one);
    if (ending !== null) ended.push(ending);
  }
  return { kept, ended: ended.sort((a, b) => byText(a.product, b.product)) };
}

function diagnose(checked: readonly Checked[]): Diagnosis {
  if (checked.every(({ result }) => OUTCOME_OF_REASON[result.reason] === 'unverified')) {
    return { diagnosis: 'runner', evidenceHosts: 0, problemProducts: [] };
  }
  const evidenceHosts = new Set<string>();
  const problemHosts = new Set<string>();
  const problemProducts: SourceProductId[] = [];
  for (const { result, facts } of checked) {
    const meaning = meaningOf(result.reason);
    if (meaning === 'no-evidence') continue;
    evidenceHosts.add(facts.host);
    if (meaning === 'healthy') continue;
    problemHosts.add(facts.host);
    problemProducts.push(result.product);
  }
  const widespread = evidenceHosts.size >= WIDESPREAD_MIN_HOSTS && problemHosts.size * 2 > evidenceHosts.size;
  return { diagnosis: widespread ? 'widespread' : null, evidenceHosts: evidenceHosts.size, problemProducts };
}

function nextWidespread(
  current: WidespreadState | null,
  diagnosis: Diagnosis,
  clock: Clock
): { state: WidespreadState | null; change: HistoryTransition | null } {
  const stamp = { at: clock.at, runId: clock.runId };
  if (diagnosis.diagnosis === 'widespread') {
    if (current === null) {
      const products = diagnosis.problemProducts;
      return { state: { since: clock.at, products }, change: { type: 'widespread-started', ...stamp, products } };
    }
    const products = [...new Set([...current.products, ...diagnosis.problemProducts])].sort(byText);
    return { state: { since: current.since, products }, change: null };
  }
  // A run with evidence from fewer hosts cannot show that the failure is over.
  if (current !== null && diagnosis.evidenceHosts >= WIDESPREAD_MIN_HOSTS) {
    return { state: null, change: { type: 'widespread-ended', ...stamp, products: current.products } };
  }
  return { state: current, change: null };
}

/** The ID of the newest incident of this product that ended less than the relapse time before `since`. */
function previousOf(
  series: readonly HistorySeries[],
  product: SourceProductId,
  since: string,
  thresholds: Thresholds
): string | null {
  let newest: { id: string; at: string } | null = null;
  for (const one of series) {
    if (one.product !== product || one.lastEnded === null) continue;
    if (newest === null || one.lastEnded.at > newest.at) newest = one.lastEnded;
  }
  if (newest === null) return null;
  return msOf(since) - msOf(newest.at) < thresholds.relapseMs ? newest.id : null;
}

function opens(problem: SeriesProblem, thresholds: Thresholds, clock: Clock): boolean {
  const { open, openContract } = thresholds;
  const ordinary = problem.count >= open.checks && clock.ms - msOf(problem.since) >= open.spanMs;
  const contract =
    problem.class === 'contract' &&
    problem.classCount >= openContract.checks &&
    clock.ms - msOf(problem.classSince) >= openContract.spanMs;
  return ordinary || contract;
}

/** The class clock starts again when the class changes; the problem's own clock does not. */
function extended(problem: SeriesProblem | null, failure: FailureClass, at: string): SeriesProblem {
  if (problem === null) return { since: at, count: 1, class: failure, classSince: at, classCount: 1 };
  if (problem.class === failure) return { ...problem, count: problem.count + 1, classCount: problem.classCount + 1 };
  return { ...problem, count: problem.count + 1, class: failure, classSince: at, classCount: 1 };
}

function healthy(series: HistorySeries, thresholds: Thresholds, clock: Clock, changes: Changes): HistorySeries {
  const checked: HistorySeries = { ...series, lastEvidenceAt: clock.at, lastHealthyAt: clock.at };
  const { incident } = series;
  if (incident === null) return { ...checked, problem: null };
  const healthyChecks = incident.healthyChecks + 1;
  if (healthyChecks < thresholds.healthyChecksToEnd) return { ...checked, incident: { ...incident, healthyChecks } };
  const ending = endingOf(series);
  if (ending !== null) {
    changes.byProduct.push({ type: 'recovered', at: clock.at, runId: clock.runId, incidents: [ending] });
  }
  return { ...checked, problem: null, incident: null, lastEnded: { id: incident.id, at: clock.at } };
}

function problem(
  series: HistorySeries,
  others: readonly HistorySeries[],
  failure: FailureClass,
  facts: ProductFacts,
  thresholds: Thresholds,
  clock: Clock,
  changes: Changes
): HistorySeries {
  const next = extended(series.problem, failure, clock.at);
  const checked: HistorySeries = { ...series, lastEvidenceAt: clock.at, problem: next };
  const { incident } = series;
  if (incident !== null) {
    if (incident.class !== failure) {
      changes.byProduct.push({
        type: 'class-changed',
        at: clock.at,
        runId: clock.runId,
        formerClass: incident.class,
        incidents: [
          { product: series.product, id: incident.id, class: failure, since: next.since, previous: incident.previous },
        ],
      });
    }
    return { ...checked, incident: { ...incident, class: failure, healthyChecks: 0 } };
  }
  if (!opens(next, thresholds, clock)) return checked;
  const opened = {
    product: series.product,
    id: incidentId(series.product, next.since),
    class: failure,
    since: next.since,
    previous: previousOf(others, series.product, next.since, thresholds),
  };
  changes.opened.push({ host: facts.host, incident: opened });
  return {
    ...checked,
    incident: { id: opened.id, openedAt: clock.at, class: failure, healthyChecks: 0, previous: opened.previous },
  };
}

/** Applies one result to the series of its product, in place in `series`. */
function apply(
  series: HistorySeries[],
  { result, facts }: Checked,
  held: boolean,
  run: RunFacts,
  clock: Clock,
  changes: Changes
): void {
  let current = -1;
  series.forEach((one, index) => {
    if (one.product === result.product && (current === -1 || one.lastRunAt > series[current].lastRunAt)) {
      current = index;
    }
  });
  if (current !== -1 && !hasKeyOf(series[current], result)) {
    const closed = series[current];
    const ending = endingOf(closed);
    if (ending !== null) {
      changes.byProduct.push({ type: 'superseded', at: clock.at, runId: clock.runId, incidents: [ending] });
    }
    series[current] = {
      ...closed,
      problem: null,
      incident: null,
      lastEnded: ending === null ? closed.lastEnded : { id: ending.id, at: clock.at },
    };
  }

  let index = series.findIndex(one => hasKeyOf(one, result));
  if (index === -1) {
    series.push({
      product: result.product,
      scope: result.scope,
      probeVersion: result.probeVersion,
      startedAt: clock.at,
      lastRunAt: clock.at,
      lastEvidenceAt: null,
      lastHealthyAt: null,
      problem: null,
      incident: null,
      lastEnded: null,
      results: [],
    });
    index = series.length - 1;
  }

  const before = series[index];
  const meaning = meaningOf(result.reason);
  const isHeld = held && meaning !== 'healthy' && meaning !== 'no-evidence';
  const entry = { at: clock.at, reason: result.reason, held: isHeld, probe: result.probe, elapsedMs: result.elapsedMs };
  const touched: HistorySeries = { ...before, lastRunAt: clock.at, results: [...before.results, entry] };
  // No evidence, or a problem that a widespread run holds back: no count and no clock moves.
  if (meaning === 'no-evidence' || isHeld) {
    series[index] = touched;
    return;
  }

  const silent =
    touched.incident === null &&
    touched.lastEvidenceAt !== null &&
    clock.ms - msOf(touched.lastEvidenceAt) > SILENCE_MS;
  const fresh: HistorySeries = silent ? { ...touched, problem: null } : touched;
  const thresholds = thresholdsFor(result.product, facts.isWarning, run.overrides);
  series[index] =
    meaning === 'healthy'
      ? healthy(fresh, thresholds, clock, changes)
      : problem(fresh, series, meaning, facts, thresholds, clock, changes);
}

/** One `opened` transition for each host and class, in the order of their first product. */
function groupOpened(opened: readonly Opened[], clock: Clock): HistoryTransition[] {
  const groups = new Map<string, TransitionIncident[]>();
  for (const { host, incident } of opened) {
    const key = `${host}\n${incident.class}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [incident]);
    else group.push(incident);
  }
  return [...groups.values()].map(incidents => ({ type: 'opened', at: clock.at, runId: clock.runId, incidents }));
}

/** Drops what is more than 90 days old, then the oldest past the count. */
function bounded<T>(items: readonly T[], timeOf: (item: T) => string, max: number, clock: Clock): T[] {
  return items.filter(item => !isPastRetention(timeOf(item), clock)).slice(-max);
}

export function advance(state: HistoryState, report: CheckedReport, run: RunFacts, nowMs: number): AdvanceOutcome {
  const checked = checkRun(state, report, run, nowMs);
  if (checked === 'already-recorded') return { kind: 'already-recorded' };
  if (typeof checked === 'string') return { kind: 'refused', reason: checked };

  const clock: Clock = { at: report.startedAt, ms: msOf(report.startedAt), runId: run.id };
  const transitions: HistoryTransition[] = [];

  // Before the results, so a product that comes back after 90 days starts a new series.
  const { kept, ended } = expire(state.series, clock);
  if (ended.length > 0) transitions.push({ type: 'expired', at: clock.at, runId: run.id, incidents: ended });

  const diagnosis = diagnose(checked);
  const series = [...kept];
  let widespread = state.widespread;
  if (diagnosis.diagnosis !== 'runner') {
    const next = nextWidespread(state.widespread, diagnosis, clock);
    widespread = next.state;
    if (next.change !== null) transitions.push(next.change);
    const changes: Changes = { byProduct: [], opened: [] };
    const held = diagnosis.diagnosis === 'widespread';
    for (const one of checked) apply(series, one, held, run, clock, changes);
    transitions.push(...changes.byProduct, ...groupOpened(changes.opened, clock));
  }

  const newRun: HistoryRun = {
    id: run.id,
    runner: run.runner,
    revision: report.revision,
    startedAt: clock.at,
    elapsedMs: report.elapsedMs,
    diagnosis: diagnosis.diagnosis,
  };
  const next: HistoryState = {
    format: state.format,
    stateVersion: state.stateVersion,
    createdAt: state.createdAt,
    widespread,
    series: series
      .map(one => ({ ...one, results: bounded(one.results, result => result.at, MAX_RESULTS_PER_SERIES, clock) }))
      .sort(bySeriesKey),
    runs: bounded([...state.runs, newRun], one => one.startedAt, MAX_RUNS, clock),
    transitions: bounded([...state.transitions, ...transitions], one => one.at, MAX_TRANSITIONS, clock),
  };
  return { kind: 'advanced', state: next, transitions };
}
