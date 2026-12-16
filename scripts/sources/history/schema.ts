import { PROBE_IDS, SOURCE_PRODUCT_IDS } from '../../../src/sources/schema.js';
import type { ProbeId, SourceProductId } from '../../../src/sources/schema.js';
import {
  OUTCOME_OF_REASON,
  PROBE_OUTCOMES,
  PROBE_REASONS,
  PROBE_REPORT_VERSION,
  PROBE_SCOPES,
} from '../probe/report.js';
import type { ProbeReason, ProbeScope } from '../probe/report.js';

/**
 * The health history of the weather sources: its types, its closed word lists, its bounds, and
 * the strict readers of a check report and of a stored history. Pure.
 *
 * Every string that a reader lets through is a product or probe ID, a word from a list, a time, a
 * git hash, an incident ID, or a run ID or runner name in a narrow pattern. So no upstream text
 * can enter the history. A refusal names the field and never quotes its value.
 */

export const HISTORY_FORMAT = 'weather-source-history';
export const HISTORY_STATE_VERSION = 1;

export const REPORT_MAX_BYTES = 1024 * 1024;
export const STORE_MAX_BYTES = 8 * 1024 * 1024;

/** Something exactly this old is kept. */
export const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const MAX_RUNS = 1000;
export const MAX_RESULTS_PER_SERIES = 1000;
export const MAX_TRANSITIONS = 500;

export const FAILURE_CLASSES = ['unreachable', 'refused', 'contract', 'no-data', 'partial', 'check-fault'] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

/** `runner`: the run gave no evidence. `widespread`: most of the hosts that it asked had a problem. */
export const RUN_DIAGNOSES = ['runner', 'widespread'] as const;
export type RunDiagnosis = (typeof RUN_DIAGNOSES)[number];

export const WIDESPREAD_TRANSITION_TYPES = ['widespread-started', 'widespread-ended'] as const;
export const INCIDENT_TRANSITION_TYPES = ['opened', 'recovered', 'superseded', 'expired'] as const;
export const TRANSITION_TYPES = [
  ...WIDESPREAD_TRANSITION_TYPES,
  ...INCIDENT_TRANSITION_TYPES,
  'class-changed',
] as const;
export type TransitionType = (typeof TRANSITION_TYPES)[number];

/** Every time in a history is the start of a run, in UTC, as `toISOString()` writes it. */
export interface HistoryResult {
  readonly at: string;
  readonly reason: ProbeReason;
  /** True for a problem that did not count, because most hosts failed in the same run. */
  readonly held: boolean;
  readonly probe: ProbeId;
  readonly elapsedMs: number;
}

export interface SeriesProblem {
  readonly since: string;
  readonly count: number;
  /** The class of the newest problem, with the start and length of its unbroken run. */
  readonly class: FailureClass;
  readonly classSince: string;
  readonly classCount: number;
}

/** It starts at the `since` of its series' problem. */
export interface SeriesIncident {
  readonly id: string;
  readonly openedAt: string;
  readonly class: FailureClass;
  /** Healthy checks in a row since the last problem. */
  readonly healthyChecks: number;
  /** The ID of the incident that this one soon followed. */
  readonly previous: string | null;
}

export interface EndedIncident {
  readonly id: string;
  readonly at: string;
}

/** One product, checked in one way. */
export interface HistorySeries {
  readonly product: SourceProductId;
  readonly scope: ProbeScope;
  readonly probeVersion: number;
  /** Its first run. */
  readonly startedAt: string;
  /** Its newest result, with evidence or without. */
  readonly lastRunAt: string;
  readonly lastEvidenceAt: string | null;
  readonly lastHealthyAt: string | null;
  readonly problem: SeriesProblem | null;
  readonly incident: SeriesIncident | null;
  readonly lastEnded: EndedIncident | null;
  /** Old to new. */
  readonly results: readonly HistoryResult[];
}

export interface HistoryRun {
  readonly id: string;
  readonly runner: string;
  readonly revision: string | null;
  readonly startedAt: string;
  readonly elapsedMs: number;
  readonly diagnosis: RunDiagnosis | null;
}

export interface TransitionIncident {
  readonly product: SourceProductId;
  readonly id: string;
  readonly class: FailureClass;
  readonly since: string;
  readonly previous: string | null;
}

export interface WidespreadTransition {
  readonly type: (typeof WIDESPREAD_TRANSITION_TYPES)[number];
  readonly at: string;
  readonly runId: string;
  readonly products: readonly SourceProductId[];
}

export interface IncidentTransition {
  readonly type: (typeof INCIDENT_TRANSITION_TYPES)[number];
  readonly at: string;
  readonly runId: string;
  readonly incidents: readonly TransitionIncident[];
}

export interface ClassChangedTransition {
  readonly type: 'class-changed';
  readonly at: string;
  readonly runId: string;
  /** Each incident here has the new class. */
  readonly formerClass: FailureClass;
  readonly incidents: readonly TransitionIncident[];
}

export type HistoryTransition = WidespreadTransition | IncidentTransition | ClassChangedTransition;

export interface WidespreadState {
  readonly since: string;
  readonly products: readonly SourceProductId[];
}

export interface HistoryState {
  readonly format: typeof HISTORY_FORMAT;
  readonly stateVersion: typeof HISTORY_STATE_VERSION;
  readonly createdAt: string;
  readonly widespread: WidespreadState | null;
  readonly series: readonly HistorySeries[];
  /** Old to new. */
  readonly runs: readonly HistoryRun[];
  /** Old to new. */
  readonly transitions: readonly HistoryTransition[];
}

/** What the history takes from one result of a check report. The outcome follows from the reason. */
export interface CheckedResult {
  readonly product: SourceProductId;
  readonly probe: ProbeId;
  readonly probeVersion: number;
  readonly scope: ProbeScope;
  readonly reason: ProbeReason;
  readonly elapsedMs: number;
}

export interface CheckedReport {
  readonly revision: string | null;
  readonly startedAt: string;
  readonly elapsedMs: number;
  readonly results: readonly CheckedResult[];
}

/** From a former product ID to the current one. */
export type ProductAliases = ReadonlyMap<string, SourceProductId>;

export type ReadOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problem: string };

export const emptyState = (createdAt: string): HistoryState => ({
  format: HISTORY_FORMAT,
  stateVersion: HISTORY_STATE_VERSION,
  createdAt,
  widespread: null,
  series: [],
  runs: [],
  transitions: [],
});

export const incidentId = (product: SourceProductId, since: string): string => `${product}@${since}`;

/** The pattern of a run ID and of a runner name. */
export const isRunName = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(value);

/** The length keeps out years past 9999, which have a longer form. */
const isTime = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length !== 24) return false;
  const ms = Date.parse(value);
  return !Number.isNaN(ms) && new Date(ms).toISOString() === value;
};

const isRevision = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);

export const isOneOf = <T>(list: readonly T[], value: unknown): value is T => (list as readonly unknown[]).includes(value);

class ReadProblem extends Error {}

/** `at` is the place of the value, such as `results[2].reason`, and is empty at the top. */
export type Reader<T> = (value: unknown, at: string) => T;

export const refuse = (at: string, problem: string): never => {
  throw new ReadProblem(`${at === '' ? 'The top level' : at} ${problem}.`);
};

export const where =
  <T>(test: (value: unknown) => value is T, problem: string): Reader<T> =>
  (value, at) =>
    test(value) ? value : refuse(at, problem);

export const oneOf = <T>(list: readonly T[]): Reader<T> =>
  where((value): value is T => isOneOf(list, value), 'is missing or is not a known word');

export const integerFrom = (least: number): Reader<number> =>
  where(
    (value): value is number => Number.isSafeInteger(value) && (value as number) >= least,
    `is not a whole number of ${least} or more`
  );

export const orNull =
  <T>(read: Reader<T>): Reader<T | null> =>
  (value, at) =>
    value === null ? null : read(value, at);

export const listOf =
  <T>(read: Reader<T>): Reader<readonly T[]> =>
  (value, at) =>
    Array.isArray(value) ? value.map((item, index) => read(item, `${at}[${index}]`)) : refuse(at, 'is not a list');

export const filled =
  <T>(read: Reader<readonly T[]>): Reader<readonly T[]> =>
  (value, at) => {
    const items = read(value, at);
    return items.length > 0 ? items : refuse(at, 'is empty');
  };

/** Reads own keys only, and builds a new object from the named fields, in their order here. */
export const fieldsOf =
  <T extends object>(
    fields: { readonly [K in keyof T]-?: Reader<T[K]> },
    unknownFields: 'drop' | 'refuse'
  ): Reader<T> =>
  (value, at) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return refuse(at, 'is not an object');
    const own = new Map<string, unknown>(Object.entries(value));
    const known = Object.entries<Reader<unknown>>(fields);
    const copy = known.map(([key, read]) => [key, read(own.get(key), at === '' ? key : `${at}.${key}`)]);
    if (unknownFields === 'refuse' && own.size > known.length) return refuse(at, 'has a field that is not known');
    return Object.fromEntries(copy) as T;
  };

/** Refuses the second item with a key that an earlier one has. */
export function refuseRepeats<T>(items: readonly T[], keyOf: (item: T) => string, at: string, problem: string): void {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    const key = keyOf(item);
    if (seen.has(key)) refuse(`${at}[${index}]`, problem);
    seen.add(key);
  });
}

export function outcomeOf<T>(read: () => T): ReadOutcome<T> {
  try {
    return { ok: true, value: read() };
  } catch (error) {
    if (error instanceof ReadProblem) return { ok: false, problem: error.message };
    throw error;
  }
}

export const time = where(isTime, 'is not a UTC time with milliseconds');
const runName = where(isRunName, 'is not 1 to 64 letters, digits, dots, underscores or hyphens');
export const revision = orNull(where(isRevision, 'is not null or a git commit of 40 characters'));
const duration = integerFrom(0);
const flag = where((value): value is boolean => typeof value === 'boolean', 'is not true or false');

const reportResult = fieldsOf(
  {
    product: oneOf(SOURCE_PRODUCT_IDS),
    probe: oneOf(PROBE_IDS),
    probeVersion: integerFrom(1),
    scope: oneOf(PROBE_SCOPES),
    outcome: oneOf(PROBE_OUTCOMES),
    reason: oneOf(PROBE_REASONS),
    elapsedMs: duration,
    checkedAt: time,
  },
  'drop'
);

const checkedResult: Reader<CheckedResult> = (value, at) => {
  const { product, probe, probeVersion, scope, outcome, reason, elapsedMs } = reportResult(value, at);
  if (OUTCOME_OF_REASON[reason] !== outcome) return refuse(`${at}.outcome`, 'does not match the reason');
  return { product, probe, probeVersion, scope, reason, elapsedMs };
};

const report = fieldsOf(
  {
    reportVersion: oneOf([PROBE_REPORT_VERSION]),
    revision,
    startedAt: time,
    elapsedMs: duration,
    results: filled(listOf(checkedResult)),
  },
  'drop'
);

/** Reads the JSON of `sources:check`. Fields that the history does not use are dropped. */
export const readReport = (value: unknown): ReadOutcome<CheckedReport> =>
  outcomeOf(() => {
    const { revision, startedAt, elapsedMs, results } = report(value, '');
    refuseRepeats(results, result => result.product, 'results', 'is a second result for one product');
    return { revision, startedAt, elapsedMs, results };
  });

const failureClass = oneOf(FAILURE_CLASSES);

const historyResult = fieldsOf<HistoryResult>(
  { at: time, reason: oneOf(PROBE_REASONS), held: flag, probe: oneOf(PROBE_IDS), elapsedMs: duration },
  'refuse'
);

const seriesProblem = fieldsOf<SeriesProblem>(
  { since: time, count: integerFrom(1), class: failureClass, classSince: time, classCount: integerFrom(1) },
  'refuse'
);

const historyRun = fieldsOf<HistoryRun>(
  {
    id: runName,
    runner: runName,
    revision,
    startedAt: time,
    elapsedMs: duration,
    diagnosis: orNull(oneOf(RUN_DIAGNOSES)),
  },
  'refuse'
);

function currentProductOf(value: unknown, aliases: ProductAliases): SourceProductId | undefined {
  if (isOneOf(SOURCE_PRODUCT_IDS, value)) return value;
  return typeof value === 'string' ? aliases.get(value) : undefined;
}

/** An incident keeps its ID when its product is renamed, so the ID may hold a former name. */
export const incidentIdReader = (aliases: ProductAliases): Reader<string> =>
  where((value): value is string => {
    if (typeof value !== 'string') return false;
    const [name, since, ...rest] = value.split('@');
    return rest.length === 0 && currentProductOf(name, aliases) !== undefined && isTime(since);
  }, 'is not an incident ID');

function stateReader(aliases: ProductAliases): Reader<HistoryState> {
  const currentProduct = (value: unknown): SourceProductId | undefined => currentProductOf(value, aliases);
  const product: Reader<SourceProductId> = (value, at) =>
    currentProduct(value) ?? refuse(at, 'is missing or is not a known product');

  const incident = incidentIdReader(aliases);

  const series = fieldsOf<HistorySeries>(
    {
      product,
      scope: oneOf(PROBE_SCOPES),
      probeVersion: integerFrom(1),
      startedAt: time,
      lastRunAt: time,
      lastEvidenceAt: orNull(time),
      lastHealthyAt: orNull(time),
      problem: orNull(seriesProblem),
      incident: orNull(
        fieldsOf<SeriesIncident>(
          {
            id: incident,
            openedAt: time,
            class: failureClass,
            healthyChecks: integerFrom(0),
            previous: orNull(incident),
          },
          'refuse'
        )
      ),
      lastEnded: orNull(fieldsOf<EndedIncident>({ id: incident, at: time }, 'refuse')),
      results: listOf(historyResult),
    },
    'refuse'
  );

  const products = filled(listOf(product));
  const incidents = filled(
    listOf(
      fieldsOf<TransitionIncident>(
        { product, id: incident, class: failureClass, since: time, previous: orNull(incident) },
        'refuse'
      )
    )
  );
  const widespreadTransition = fieldsOf<WidespreadTransition>(
    { type: oneOf(WIDESPREAD_TRANSITION_TYPES), at: time, runId: runName, products },
    'refuse'
  );
  const incidentTransition = fieldsOf<IncidentTransition>(
    { type: oneOf(INCIDENT_TRANSITION_TYPES), at: time, runId: runName, incidents },
    'refuse'
  );
  const classChangedTransition = fieldsOf<ClassChangedTransition>(
    { type: oneOf(['class-changed']), at: time, runId: runName, formerClass: failureClass, incidents },
    'refuse'
  );
  const transitionType = fieldsOf({ type: oneOf(TRANSITION_TYPES) }, 'drop');
  const transition: Reader<HistoryTransition> = (value, at) => {
    const { type } = transitionType(value, at);
    if (type === 'class-changed') return classChangedTransition(value, at);
    return isOneOf(WIDESPREAD_TRANSITION_TYPES, type) ? widespreadTransition(value, at) : incidentTransition(value, at);
  };

  return fieldsOf<HistoryState>(
    {
      // First, so a foreign or later file is named as such and not by its first odd field.
      format: oneOf([HISTORY_FORMAT]),
      stateVersion: oneOf([HISTORY_STATE_VERSION]),
      createdAt: time,
      widespread: orNull(fieldsOf<WidespreadState>({ since: time, products }, 'refuse')),
      series: listOf(series),
      runs: listOf(historyRun),
      transitions: listOf(transition),
    },
    'refuse'
  );
}

/**
 * Reads a stored history, and refuses a field that it does not know. A former product ID becomes
 * the current one. Incident IDs stay as they are. The order of every list stays too.
 */
export const readState = (value: unknown, aliases: ProductAliases): ReadOutcome<HistoryState> =>
  outcomeOf(() => {
    const state = stateReader(aliases)(value, '');
    refuseRepeats(
      state.series,
      series => `${series.product} ${series.scope} ${series.probeVersion}`,
      'series',
      'has the product, scope and probe version of an earlier one'
    );
    state.series.forEach((series, index) => {
      if (series.incident !== null && series.problem === null) {
        refuse(`series[${index}]`, 'has an incident but no problem');
      }
    });
    refuseRepeats(state.runs, run => run.id, 'runs', 'has the ID of an earlier one');
    // The rules take the last run as the newest. ISO times of one length sort as text.
    state.runs.forEach((run, index) => {
      const before = state.runs[index - 1];
      if (before !== undefined && before.startedAt >= run.startedAt) {
        refuse(`runs[${index}]`, 'is not later than the one before it');
      }
    });
    return state;
  });
