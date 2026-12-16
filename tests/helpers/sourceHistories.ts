import { advance } from '../../scripts/sources/history/advance.js';
import type { ProductFacts } from '../../scripts/sources/history/advance.js';
import { emptyState } from '../../scripts/sources/history/schema.js';
import type { CheckedReport, HistoryState } from '../../scripts/sources/history/schema.js';
import type { ProductText } from '../../scripts/sources/incidents/render.js';
import type { ProbeReason, ProbeScope } from '../../scripts/sources/probe/report.js';
import type { ProbeId, SourceProductId } from '../../src/sources/schema.js';

/** Histories made by the real `advance` from invented reports, on invented hosts. */

export const HOUR = 3_600_000;
const BASE_MS = Date.parse('2026-12-01T00:00:00.000Z');
export const at = (hours: number, ms = 0): string => new Date(BASE_MS + hours * HOUR + ms).toISOString();

export const COMMIT = 'a'.repeat(40);
export const OTHER_COMMIT = 'b'.repeat(40);

const SETUP: Readonly<Partial<Record<SourceProductId, readonly [ProbeId, ProbeScope, string]>>> = {
  'eccc-swob': ['eccc-swob-station', 'sample', 'host-a'],
  'nea-rain': ['nea-station-file', 'file', 'host-b'],
  'nea-wbgt': ['nea-station-file', 'file', 'host-b'],
  pegelonline: ['pegelonline-gauge', 'point', 'host-c'],
  'open-meteo-forecast': ['open-meteo-forecast', 'point', 'host-d'],
  'smn-argentina-cap': ['national-cap-index', 'index-only', 'host-e'],
};

const PRODUCTS: ReadonlyMap<SourceProductId, ProductFacts> = new Map(
  Object.entries(SETUP).map(([id, [, scope, host]]) => [id as SourceProductId, { host, isWarning: scope === 'index-only' }])
);

export const TEXT_FACTS: ReadonlyMap<SourceProductId, ProductText> = new Map(
  [...PRODUCTS].map(([id, { isWarning }]) => [
    id,
    { title: `Title of ${id}`, producer: `Producer of ${id}`, tool: 'get_current_conditions', indexOnly: isWarning },
  ])
);

export type Checks = Partial<Record<SourceProductId, ProbeReason>>;

export interface Step {
  readonly hours: number;
  readonly checks: Checks;
  readonly revision?: string | null;
  readonly scope?: ProbeScope;
  readonly probeVersion?: number;
}

export function reportOf({ hours, checks, revision = COMMIT, scope, probeVersion = 1 }: Step): CheckedReport {
  return {
    revision,
    startedAt: at(hours),
    elapsedMs: 900,
    results: Object.entries(checks).map(([id, reason]) => {
      const product = id as SourceProductId;
      const setup = SETUP[product];
      if (setup === undefined) throw new Error(`No setup for ${product}`);
      return { product, probe: setup[0], probeVersion, scope: scope ?? setup[1], reason, elapsedMs: 40 };
    }),
  };
}

/** The history after each step. */
export function snapshots(steps: readonly Step[]): HistoryState[] {
  let state = emptyState(at(-24));
  return steps.map((step, index) => {
    const outcome = advance(
      state,
      reportOf(step),
      { id: `run-${index}`, runner: 'test', products: PRODUCTS },
      Date.parse(at(step.hours))
    );
    if (outcome.kind !== 'advanced') throw new Error(`Step ${index} was ${outcome.kind}`);
    state = outcome.state;
    return state;
  });
}

export function historyOf(steps: readonly Step[]): HistoryState {
  const state = snapshots(steps).at(-1);
  if (state === undefined) throw new Error('No step');
  return state;
}

/** One product that fails at hours 0, 12 and 24, so an incident opens at 24. */
export const outage = (product: SourceProductId = 'pegelonline', reason: ProbeReason = 'server-error'): Step[] =>
  [0, 12, 24].map(hours => ({ hours, checks: { [product]: reason } }));
