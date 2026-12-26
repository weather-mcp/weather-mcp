import { describe, it, expect } from 'vitest';
import { advance } from '../../scripts/sources/history/advance.js';
import type { AdvanceOutcome, ProductFacts, RunFacts } from '../../scripts/sources/history/advance.js';
import { emptyState, readState } from '../../scripts/sources/history/schema.js';
import type {
  CheckedReport,
  HistoryRun,
  HistorySeries,
  HistoryState,
  HistoryTransition,
} from '../../scripts/sources/history/schema.js';
import type { ProbeReason, ProbeScope } from '../../scripts/sources/probe/report.js';
import type { ProbeId, SourceProductId } from '../../src/sources/schema.js';

// Every limit here is a literal, so a changed constant turns a row red.
const MINUTE = 60000;
const HOUR = 3600000;
const DAY = 86400000;

const BASE_MS = Date.parse('2026-12-01T00:00:00.000Z');
const at = (offsetMs: number): string => new Date(BASE_MS + offsetMs).toISOString();

const PROBE_OF: Readonly<Record<SourceProductId, ProbeId>> = {
  'eccc-swob': 'eccc-swob-station',
  'nea-wbgt': 'nea-station-file',
  'nea-rain': 'nea-station-file',
  'nea-air-temperature': 'nea-station-file',
  'nea-humidity': 'nea-station-file',
  pegelonline: 'pegelonline-gauge',
  'open-meteo-forecast': 'open-meteo-forecast',
  'smn-argentina-cap': 'national-cap-index',
  'tci-emergency-alerts-cap': 'national-cap-index',
  'nve-avalanche': 'nve-avalanche-regions',
  'nve-landslide': 'nve-landslide-feed',
};

const SCOPE_OF: Readonly<Record<SourceProductId, ProbeScope>> = {
  'eccc-swob': 'sample',
  'nea-wbgt': 'file',
  'nea-rain': 'file',
  'nea-air-temperature': 'file',
  'nea-humidity': 'file',
  pegelonline: 'point',
  'open-meteo-forecast': 'point',
  'smn-argentina-cap': 'index-only',
  'tci-emergency-alerts-cap': 'index-only',
  'nve-avalanche': 'file',
  'nve-landslide': 'index-only',
};

/** Invented hosts. The four NEA products share one, as they do in the registry. */
const PRODUCTS: ReadonlyMap<SourceProductId, ProductFacts> = new Map<SourceProductId, ProductFacts>([
  ['eccc-swob', { host: 'host-a', isWarning: false }],
  ['nea-wbgt', { host: 'host-b', isWarning: false }],
  ['nea-rain', { host: 'host-b', isWarning: false }],
  ['nea-air-temperature', { host: 'host-b', isWarning: false }],
  ['nea-humidity', { host: 'host-b', isWarning: false }],
  ['pegelonline', { host: 'host-c', isWarning: false }],
  ['open-meteo-forecast', { host: 'host-d', isWarning: false }],
  ['smn-argentina-cap', { host: 'host-e', isWarning: true }],
  ['tci-emergency-alerts-cap', { host: 'host-f', isWarning: true }],
]);

type Check = ProbeReason | { readonly reason: ProbeReason; readonly probeVersion: number };
type Checks = Partial<Record<SourceProductId, Check>>;

interface Step {
  /** From the base time, in milliseconds. */
  readonly t: number;
  readonly checks: Checks;
  readonly id?: string;
}

const START = emptyState(at(-DAY));

function reportOf(t: number, checks: Checks): CheckedReport {
  return {
    revision: null,
    startedAt: at(t),
    elapsedMs: 15000,
    results: Object.entries(checks).map(([key, check]) => {
      const product = key as SourceProductId;
      const { reason, probeVersion } = typeof check === 'string' ? { reason: check, probeVersion: 1 } : check;
      return { product, probe: PROBE_OF[product], probeVersion, scope: SCOPE_OF[product], reason, elapsedMs: 40 };
    }),
  };
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

/**
 * In a long replay the strict reader checks one step in this many. It reads the whole state, so a
 * check at each of 481 steps took seconds and went past the test timeout on a busy machine (row 345).
 */
const READER_CHECK_EVERY = 20;

/** Every call freezes its input, and every state that comes out must pass the strict reader. */
function advanced(
  state: HistoryState,
  report: CheckedReport,
  id: string,
  nowMs = Date.parse(report.startedAt),
  readerCheck = true
): { state: HistoryState; transitions: readonly HistoryTransition[] } {
  const outcome = runAdvance(state, report, id, nowMs);
  if (outcome.kind !== 'advanced') throw new Error(`Expected an advance, got ${JSON.stringify(outcome)}`);
  if (readerCheck || outcome.transitions.length > 0) expectReadable(outcome.state);
  return outcome;
}

function expectReadable(state: HistoryState): void {
  const read = readState(JSON.parse(JSON.stringify(state)), new Map());
  if (!read.ok) throw new Error(read.problem);
  expect(read.value).toEqual(state);
}

function runAdvance(state: HistoryState, report: CheckedReport, id: string, nowMs: number): AdvanceOutcome {
  const run: RunFacts = { id, runner: 'test-runner', products: PRODUCTS };
  return advance(deepFreeze(state), deepFreeze(report), run, nowMs);
}

/**
 * Each step's changes as short lines. The strict reader checks the first steps, each step with a
 * change, one step in `READER_CHECK_EVERY`, and the last. A stored entry outlives that gap.
 */
function replay(steps: readonly Step[], start: HistoryState = START): { state: HistoryState; changes: string[][] } {
  let state = start;
  const changes: string[][] = [];
  steps.forEach((step, index) => {
    const report = reportOf(step.t, step.checks);
    const readerCheck =
      index < READER_CHECK_EVERY || index % READER_CHECK_EVERY === 0 || index === steps.length - 1;
    const out = advanced(state, report, step.id ?? `run-${index}`, Date.parse(report.startedAt), readerCheck);
    state = out.state;
    changes.push(out.transitions.map(brief));
  });
  return { state, changes };
}

function brief(change: HistoryTransition): string {
  if ('products' in change) {
    return `${change.type} ${change.products.join(' ')}`;
  }
  const incidents = change.incidents
    .map(one => `${one.id} ${one.class}${one.previous === null ? '' : ` after ${one.previous}`}`)
    .join(', ');
  return change.type === 'class-changed'
    ? `class-changed from ${change.formerClass}: ${incidents}`
    : `${change.type} ${incidents}`;
}

const all = (changes: readonly string[][]): string[] => changes.flat();

function seriesOf(state: HistoryState, product: SourceProductId, probeVersion = 1): HistorySeries {
  const found = state.series.find(one => one.product === product && one.probeVersion === probeVersion);
  if (found === undefined) throw new Error(`No series for ${product} ${probeVersion}`);
  return found;
}

/** Steps every `everyMs` from `fromMs` up to and including `toMs`. */
function every(fromMs: number, toMs: number, everyMs: number, checks: Checks, prefix: string): Step[] {
  const steps: Step[] = [];
  for (let t = fromMs; t <= toMs; t += everyMs) steps.push({ t, checks, id: `${prefix}-${t}` });
  return steps;
}

const pegelId = (t: number): string => `pegelonline@${at(t)}`;

// Healthy neighbours on other hosts, listed out of product order on purpose.
const CALM: Checks = { 'open-meteo-forecast': 'ok', 'eccc-swob': 'ok', 'nea-rain': 'quiet-index' };
const pegel = (reason: ProbeReason): Checks => ({ ...CALM, pegelonline: reason });

describe('advance: the ordinary opening rule', () => {
  it('ignores one blip', () => {
    const { state, changes } = replay([
      { t: 0, checks: pegel('server-error') },
      { t: 6 * HOUR, checks: pegel('ok') },
      { t: 12 * HOUR, checks: pegel('ok') },
    ]);
    expect(all(changes)).toEqual([]);
    expect(seriesOf(state, 'pegelonline').problem).toBeNull();
  });

  it('opens after 3 problem checks that span 24 hours, starting at the first', () => {
    const { state, changes } = replay([
      { t: 0, checks: pegel('server-error') },
      { t: 12 * HOUR, checks: pegel('timeout') },
      { t: 24 * HOUR, checks: pegel('connection-failed') },
    ]);
    expect(changes).toEqual([[], [], [`opened ${pegelId(0)} unreachable`]]);
    const series = seriesOf(state, 'pegelonline');
    expect(series.problem).toEqual({ since: at(0), count: 3, class: 'unreachable', classSince: at(0), classCount: 3 });
    expect(series.incident).toEqual({
      id: pegelId(0),
      openedAt: at(24 * HOUR),
      class: 'unreachable',
      healthyChecks: 0,
      previous: null,
    });
  });

  it('does not open at 23 hours 59 minutes', () => {
    const { changes } = replay([
      { t: 0, checks: pegel('server-error') },
      { t: 12 * HOUR, checks: pegel('server-error') },
      { t: 23 * HOUR + 59 * MINUTE, checks: pegel('server-error') },
    ]);
    expect(all(changes)).toEqual([]);
  });

  it('does not open after three checks within an hour', () => {
    const { changes } = replay([
      { t: 0, checks: pegel('server-error') },
      { t: 20 * MINUTE, checks: pegel('server-error') },
      { t: 40 * MINUTE, checks: pegel('server-error') },
    ]);
    expect(all(changes)).toEqual([]);
  });

  it('does not open after two checks 24 hours apart, and opens at the third', () => {
    const { changes } = replay([
      { t: 0, checks: pegel('server-error') },
      { t: 24 * HOUR, checks: pegel('server-error') },
      { t: 25 * HOUR, checks: pegel('server-error') },
    ]);
    expect(changes).toEqual([[], [], [`opened ${pegelId(0)} unreachable`]]);
  });

  it('copies the probe and the duration into the results and the run', () => {
    const { state } = replay([{ t: 0, checks: pegel('server-error') }]);
    expect(seriesOf(state, 'pegelonline').results).toEqual([
      { at: at(0), reason: 'server-error', held: false, probe: 'pegelonline-gauge', elapsedMs: 40 },
    ]);
    expect(state.runs).toEqual([
      { id: 'run-0', runner: 'test-runner', revision: null, startedAt: at(0), elapsedMs: 15000, diagnosis: null },
    ]);
  });
});

describe('advance: the fast opening rules', () => {
  const smn = (reason: ProbeReason): Checks => ({ ...CALM, 'smn-argentina-cap': reason });

  it('opens a warning product after 2 checks at 60 minutes, not at 59', () => {
    const early = replay([
      { t: 0, checks: smn('server-error') },
      { t: 59 * MINUTE, checks: smn('server-error') },
    ]);
    expect(all(early.changes)).toEqual([]);
    const onTime = replay([
      { t: 0, checks: smn('server-error') },
      { t: 60 * MINUTE, checks: smn('server-error') },
    ]);
    expect(onTime.changes).toEqual([[], [`opened smn-argentina-cap@${at(0)} unreachable`]]);
  });

  it('opens a contract break on an ordinary product after 2 checks at 60 minutes, not at 59', () => {
    const early = replay([
      { t: 0, checks: pegel('unusable-body') },
      { t: 59 * MINUTE, checks: pegel('too-large') },
    ]);
    expect(all(early.changes)).toEqual([]);
    const onTime = replay([
      { t: 0, checks: pegel('unusable-body') },
      { t: 60 * MINUTE, checks: pegel('too-large') },
    ]);
    expect(onTime.changes).toEqual([[], [`opened ${pegelId(0)} contract`]]);
  });

  it('starts the fast clock at the first contract check, and the incident at the first problem', () => {
    const early = replay([
      { t: 0, checks: pegel('timeout') },
      { t: 30 * MINUTE, checks: pegel('unusable-body') },
      { t: 89 * MINUTE, checks: pegel('unusable-body') },
    ]);
    expect(all(early.changes)).toEqual([]);
    const onTime = replay([
      { t: 0, checks: pegel('timeout') },
      { t: 30 * MINUTE, checks: pegel('unusable-body') },
      { t: 90 * MINUTE, checks: pegel('unusable-body') },
    ]);
    expect(onTime.changes).toEqual([[], [], [`opened ${pegelId(0)} contract`]]);
    expect(seriesOf(onTime.state, 'pegelonline').problem).toEqual({
      since: at(0),
      count: 3,
      class: 'contract',
      classSince: at(30 * MINUTE),
      classCount: 2,
    });
  });

  it('does not open fast for a contract check followed by another class', () => {
    const { changes } = replay([
      { t: 0, checks: pegel('unusable-body') },
      { t: 2 * HOUR, checks: pegel('server-error') },
    ]);
    expect(all(changes)).toEqual([]);
  });
});

/** Opens an incident on pegelonline at 24 h. */
const OUTAGE: Step[] = [
  { t: 0, checks: pegel('server-error') },
  { t: 12 * HOUR, checks: pegel('server-error') },
  { t: 24 * HOUR, checks: pegel('server-error') },
];

describe('advance: the end of an incident', () => {
  it('keeps the incident and its start after one healthy check and a problem', () => {
    const { state, changes } = replay([
      ...OUTAGE,
      { t: 30 * HOUR, checks: pegel('ok') },
      { t: 36 * HOUR, checks: pegel('server-error') },
    ]);
    expect(all(changes)).toEqual([`opened ${pegelId(0)} unreachable`]);
    const series = seriesOf(state, 'pegelonline');
    expect(series.incident?.id).toBe(pegelId(0));
    expect(series.incident?.healthyChecks).toBe(0);
    expect(series.problem?.since).toBe(at(0));
    expect(series.problem?.count).toBe(4);
  });

  it('ends after two healthy checks in a row', () => {
    const { state, changes } = replay([
      ...OUTAGE,
      { t: 30 * HOUR, checks: pegel('ok') },
      { t: 36 * HOUR, checks: pegel('server-error') },
      { t: 42 * HOUR, checks: pegel('ok') },
      { t: 48 * HOUR, checks: pegel('ok') },
    ]);
    expect(changes[5]).toEqual([]);
    expect(changes[6]).toEqual([`recovered ${pegelId(0)} unreachable`]);
    const series = seriesOf(state, 'pegelonline');
    expect(series.incident).toBeNull();
    expect(series.problem).toBeNull();
    expect(series.lastEnded).toEqual({ id: pegelId(0), at: at(48 * HOUR) });
    expect(series.lastHealthyAt).toBe(at(48 * HOUR));
  });

  const RECOVERED: Step[] = [...OUTAGE, { t: 30 * HOUR, checks: pegel('ok') }, { t: 36 * HOUR, checks: pegel('ok') }];
  const END = 36 * HOUR;

  it('names the ended incident when the first problem of the next comes 6 days 23 hours 59 minutes later', () => {
    const first = END + 6 * DAY + 23 * HOUR + 59 * MINUTE;
    // The new incident opens more than 7 days after the end, and still names the old one.
    const { changes } = replay([
      ...RECOVERED,
      { t: first, checks: pegel('timeout') },
      { t: first + 12 * HOUR, checks: pegel('timeout') },
      { t: first + 24 * HOUR, checks: pegel('timeout') },
    ]);
    expect(changes[changes.length - 1]).toEqual([`opened ${pegelId(first)} unreachable after ${pegelId(0)}`]);
  });

  it('starts a new incident with no predecessor when the first problem comes 7 days later', () => {
    const first = END + 7 * DAY;
    const { changes } = replay([
      ...RECOVERED,
      { t: first, checks: pegel('timeout') },
      { t: first + 12 * HOUR, checks: pegel('timeout') },
      { t: first + 24 * HOUR, checks: pegel('timeout') },
    ]);
    expect(changes[changes.length - 1]).toEqual([`opened ${pegelId(first)} unreachable`]);
  });
});

describe('advance: checks with no evidence', () => {
  it('moves no count and no clock during throttling in an outage', () => {
    const { state, changes } = replay([
      { t: 0, checks: pegel('server-error') },
      { t: 12 * HOUR, checks: pegel('server-error') },
      { t: 13 * HOUR, checks: pegel('rate-limited') },
      { t: 14 * HOUR, checks: pegel('host-rate-limited') },
      { t: 15 * HOUR, checks: pegel('run-limit') },
    ]);
    expect(all(changes)).toEqual([]);
    const series = seriesOf(state, 'pegelonline');
    expect(series.problem).toEqual({ since: at(0), count: 2, class: 'unreachable', classSince: at(0), classCount: 2 });
    expect(series.lastEvidenceAt).toBe(at(12 * HOUR));
    expect(series.lastRunAt).toBe(at(15 * HOUR));
    expect(series.results.map(result => result.held)).toEqual([false, false, false, false, false]);

    const after = replay([{ t: 24 * HOUR, checks: pegel('server-error'), id: 'later' }], state);
    expect(after.changes).toEqual([[`opened ${pegelId(0)} unreachable`]]);
  });

  it('keeps an incident open and its healthy count still through throttling', () => {
    const { state } = replay([
      ...OUTAGE,
      { t: 30 * HOUR, checks: pegel('ok') },
      { t: 31 * HOUR, checks: pegel('rate-limited') },
    ]);
    expect(seriesOf(state, 'pegelonline').incident?.healthyChecks).toBe(1);
  });
});

describe('advance: the class of a problem', () => {
  it('reaches 24 hours with two classes by turns, and takes the class of the check that opened it', () => {
    const { changes } = replay([
      { t: 0, checks: pegel('server-error') },
      { t: 12 * HOUR, checks: pegel('http-refused') },
      { t: 24 * HOUR, checks: pegel('stale-data') },
    ]);
    expect(changes[2]).toEqual([`opened ${pegelId(0)} no-data`]);
  });

  it('keeps the ID when the class changes in an open incident', () => {
    const { state, changes } = replay([...OUTAGE, { t: 30 * HOUR, checks: pegel('unusable-body') }]);
    expect(changes[3]).toEqual([`class-changed from unreachable: ${pegelId(0)} contract`]);
    const series = seriesOf(state, 'pegelonline');
    expect(series.incident?.id).toBe(pegelId(0));
    expect(series.incident?.class).toBe('contract');
    expect(series.incident?.openedAt).toBe(at(24 * HOUR));
  });

  it('proposes nothing when an open incident sees the same class again', () => {
    const { changes } = replay([...OUTAGE, { t: 30 * HOUR, checks: pegel('timeout') }]);
    expect(changes[3]).toEqual([]);
  });
});

describe('advance: silence', () => {
  it('keeps a pending problem after a gap of exactly 36 hours', () => {
    const { state } = replay([
      { t: 0, checks: pegel('server-error') },
      { t: 36 * HOUR, checks: pegel('server-error') },
    ]);
    expect(seriesOf(state, 'pegelonline').problem).toMatchObject({ since: at(0), count: 2 });
  });

  it('starts a pending problem again from zero after 36 hours and 1 ms', () => {
    const later = 36 * HOUR + 1;
    const { state } = replay([
      { t: 0, checks: pegel('server-error') },
      { t: later, checks: pegel('server-error') },
    ]);
    expect(seriesOf(state, 'pegelonline').problem).toEqual({
      since: at(later),
      count: 1,
      class: 'unreachable',
      classSince: at(later),
      classCount: 1,
    });
  });

  it('never touches an open incident, before or after 36 hours', () => {
    const later = 24 * HOUR + 36 * HOUR + 1;
    const { state, changes } = replay([...OUTAGE, { t: later, checks: pegel('server-error') }]);
    expect(changes[3]).toEqual([]);
    const series = seriesOf(state, 'pegelonline');
    expect(series.incident?.id).toBe(pegelId(0));
    expect(series.problem).toMatchObject({ since: at(0), count: 4 });

    const healthy = replay([
      ...OUTAGE,
      { t: 30 * HOUR, checks: pegel('ok') },
      { t: 30 * HOUR + 36 * HOUR + 1, checks: pegel('ok') },
    ]);
    expect(all(healthy.changes)).toEqual([`opened ${pegelId(0)} unreachable`, `recovered ${pegelId(0)} unreachable`]);
  });

  it('proposes nothing for a healthy check, a long gap and a healthy check', () => {
    const { state, changes } = replay([
      { t: 0, checks: pegel('ok') },
      { t: 100 * HOUR, checks: pegel('ok') },
    ]);
    expect(all(changes)).toEqual([]);
    expect(seriesOf(state, 'pegelonline').lastHealthyAt).toBe(at(100 * HOUR));
  });
});

const UNVERIFIED: Checks = {
  pegelonline: 'run-limit',
  'eccc-swob': 'no-host-answered',
  'open-meteo-forecast': 'host-rate-limited',
  'nea-rain': 'run-limit',
};

describe('advance: a runner fault', () => {
  it('records the run as a runner fault and changes nothing else, before an incident', () => {
    const before = replay([{ t: 0, checks: pegel('server-error') }]).state;
    const after = advanced(before, reportOf(HOUR, UNVERIFIED), 'fault');
    expect(after.transitions).toEqual([]);
    expect(after.state.series).toEqual(before.series);
    expect(after.state.widespread).toBeNull();
    expect(after.state.runs[after.state.runs.length - 1]).toMatchObject({ id: 'fault', diagnosis: 'runner' });
  });

  it('changes nothing in an open incident', () => {
    const before = replay([...OUTAGE, { t: 30 * HOUR, checks: pegel('ok') }]).state;
    const after = advanced(before, reportOf(31 * HOUR, UNVERIFIED), 'fault');
    expect(after.transitions).toEqual([]);
    expect(after.state.series).toEqual(before.series);
  });

  it('is not a runner fault when one result is rate-limited', () => {
    const before = replay([{ t: 0, checks: pegel('server-error') }]).state;
    const after = advanced(before, reportOf(HOUR, { ...UNVERIFIED, pegelonline: 'rate-limited' }), 'throttled');
    expect(after.state.runs[after.state.runs.length - 1].diagnosis).toBeNull();
    const series = seriesOf(after.state, 'pegelonline');
    expect(series.lastRunAt).toBe(at(HOUR));
    expect(series.lastEvidenceAt).toBe(at(0));
    expect(series.problem?.count).toBe(1);
  });
});

describe('advance: a widespread failure', () => {
  const diagnosisOf = (checks: Checks): string | null => {
    const { state } = replay([{ t: 0, checks }]);
    return state.runs[0].diagnosis;
  };

  it('is widespread at 2 of 3 hosts and 3 of 4, and not at 1 of 2 or 2 of 4', () => {
    expect(diagnosisOf({ 'eccc-swob': 'timeout', pegelonline: 'timeout', 'open-meteo-forecast': 'ok' })).toBe(
      'widespread'
    );
    expect(diagnosisOf({ 'eccc-swob': 'timeout', pegelonline: 'ok' })).toBeNull();
    expect(
      diagnosisOf({ 'eccc-swob': 'timeout', pegelonline: 'timeout', 'open-meteo-forecast': 'ok', 'nea-rain': 'ok' })
    ).toBeNull();
    expect(
      diagnosisOf({
        'eccc-swob': 'timeout',
        pegelonline: 'timeout',
        'open-meteo-forecast': 'timeout',
        'nea-rain': 'ok',
      })
    ).toBe('widespread');
  });

  it('counts a host with four products once', () => {
    const neaDown: Checks = {
      'nea-wbgt': 'timeout',
      'nea-rain': 'timeout',
      'nea-air-temperature': 'timeout',
      'nea-humidity': 'timeout',
      'eccc-swob': 'ok',
      pegelonline: 'ok',
    };
    expect(diagnosisOf(neaDown)).toBeNull();
    const neaUp: Checks = {
      'nea-wbgt': 'ok',
      'nea-rain': 'ok',
      'nea-air-temperature': 'ok',
      'nea-humidity': 'ok',
      'eccc-swob': 'timeout',
      pegelonline: 'timeout',
    };
    expect(diagnosisOf(neaUp)).toBe('widespread');
  });

  it('counts only hosts that gave evidence', () => {
    expect(
      diagnosisOf({ 'eccc-swob': 'timeout', pegelonline: 'timeout', 'open-meteo-forecast': 'rate-limited' })
    ).toBeNull();
  });

  const WIDE: Checks = { pegelonline: 'server-error', 'open-meteo-forecast': 'ok', 'eccc-swob': 'timeout' };
  const WEEK = every(0, 7 * DAY, 6 * HOUR, WIDE, 'wide');

  it('starts once in a week of widespread runs, and opens no incident', () => {
    const { state, changes } = replay(WEEK);
    expect(all(changes)).toEqual(['widespread-started eccc-swob pegelonline']);
    expect(state.widespread).toEqual({ since: at(0), products: ['eccc-swob', 'pegelonline'] });
    const series = seriesOf(state, 'pegelonline');
    expect(series.problem).toBeNull();
    expect(series.lastEvidenceAt).toBeNull();
    expect(series.results.every(result => result.held)).toBe(true);
    expect(series.results).toHaveLength(29);
    expect(seriesOf(state, 'open-meteo-forecast').results.every(result => !result.held)).toBe(true);
    expect(state.runs.every(run => run.diagnosis === 'widespread')).toBe(true);
  });

  it('adds later products to the open state', () => {
    const { state, changes } = replay([
      { t: 0, checks: WIDE },
      { t: HOUR, checks: { ...WIDE, 'nea-rain': 'timeout' } },
    ]);
    expect(changes[1]).toEqual([]);
    expect(state.widespread?.products).toEqual(['eccc-swob', 'nea-rain', 'pegelonline']);
  });

  it('ends at the first run with evidence from 3 hosts that is not widespread', () => {
    const { state, changes } = replay([
      ...WEEK,
      { t: 7 * DAY + HOUR, checks: { pegelonline: 'ok', 'eccc-swob': 'ok' } },
      { t: 7 * DAY + 2 * HOUR, checks: { pegelonline: 'ok', 'eccc-swob': 'ok', 'open-meteo-forecast': 'ok' } },
    ]);
    expect(changes[changes.length - 2]).toEqual([]);
    expect(changes[changes.length - 1]).toEqual(['widespread-ended eccc-swob pegelonline']);
    expect(state.widespread).toBeNull();
  });

  it('keeps the state through a run with 2 hosts, whose checks count as usual', () => {
    const before = replay([{ t: 0, checks: WIDE }]).state;
    const after = advanced(before, reportOf(HOUR, { pegelonline: 'server-error', 'eccc-swob': 'timeout' }), 'two');
    expect(after.transitions).toEqual([]);
    expect(after.state.widespread).toEqual(before.widespread);
    expect(after.state.runs[1].diagnosis).toBeNull();
    expect(seriesOf(after.state, 'pegelonline').problem).toMatchObject({ since: at(HOUR), count: 1 });
    expect(seriesOf(after.state, 'pegelonline').lastEvidenceAt).toBe(at(HOUR));
  });

  it('ends an incident with healthy checks in a widespread run', () => {
    const others: Checks = { 'eccc-swob': 'timeout', 'open-meteo-forecast': 'timeout', pegelonline: 'ok' };
    const { state, changes } = replay([...OUTAGE, { t: 30 * HOUR, checks: others }, { t: 36 * HOUR, checks: others }]);
    expect(changes[3]).toEqual(['widespread-started eccc-swob open-meteo-forecast']);
    expect(changes[4]).toEqual([`recovered ${pegelId(0)} unreachable`]);
    expect(seriesOf(state, 'pegelonline').incident).toBeNull();
  });

  it('starts a pending outage again from zero after a widespread week', () => {
    const { state, changes } = replay([
      { t: -12 * HOUR, checks: pegel('server-error') },
      { t: -6 * HOUR, checks: pegel('server-error') },
      ...WEEK,
      { t: 7 * DAY + 6 * HOUR, checks: pegel('server-error') },
    ]);
    expect(all(changes)).toEqual([
      'widespread-started eccc-swob pegelonline',
      'widespread-ended eccc-swob pegelonline',
    ]);
    expect(seriesOf(state, 'pegelonline').problem).toMatchObject({ since: at(7 * DAY + 6 * HOUR), count: 1 });
  });

  it('keeps the last evidence still through a held check', () => {
    const { state } = replay([
      { t: -6 * HOUR, checks: pegel('server-error') },
      { t: 0, checks: WIDE },
    ]);
    const series = seriesOf(state, 'pegelonline');
    expect(series.lastEvidenceAt).toBe(at(-6 * HOUR));
    expect(series.lastRunAt).toBe(at(0));
    expect(series.problem).toMatchObject({ since: at(-6 * HOUR), count: 1 });
  });
});

describe('advance: incidents that open together', () => {
  it('lists four products on one host in one transition', () => {
    const nea: Checks = {
      'nea-wbgt': 'server-error',
      'eccc-swob': 'ok',
      'nea-humidity': 'timeout',
      pegelonline: 'ok',
      'nea-rain': 'server-error',
      'nea-air-temperature': 'connection-failed',
    };
    const { changes } = replay([
      { t: 0, checks: nea },
      { t: 12 * HOUR, checks: nea },
      { t: 24 * HOUR, checks: nea },
    ]);
    expect(changes[2]).toEqual([
      `opened nea-air-temperature@${at(0)} unreachable, nea-humidity@${at(0)} unreachable, ` +
        `nea-rain@${at(0)} unreachable, nea-wbgt@${at(0)} unreachable`,
    ]);
  });

  it('gives one transition for each class on a host, and one for each host', () => {
    const mixed: Checks = {
      'nea-wbgt': 'server-error',
      'eccc-swob': 'ok',
      'nea-humidity': 'no-usable-reading',
      pegelonline: 'timeout',
      'nea-rain': 'server-error',
      'nea-air-temperature': 'stale-data',
      'open-meteo-forecast': 'ok',
      'smn-argentina-cap': 'ok',
    };
    const { changes } = replay([
      { t: 0, checks: mixed },
      { t: 12 * HOUR, checks: mixed },
      { t: 24 * HOUR, checks: mixed },
    ]);
    expect(changes[2]).toEqual([
      `opened nea-air-temperature@${at(0)} no-data, nea-humidity@${at(0)} no-data`,
      `opened nea-rain@${at(0)} unreachable, nea-wbgt@${at(0)} unreachable`,
      `opened ${pegelId(0)} unreachable`,
    ]);
  });
});

describe('advance: scope and overrides', () => {
  it('keeps two scopes of one product apart, and a scope change supersedes the open incident', () => {
    const scoped = (t: number, scope: ProbeScope, reason: ProbeReason): CheckedReport => ({
      revision: null,
      startedAt: at(t),
      elapsedMs: 15000,
      results: [
        {
          product: 'pegelonline',
          probe: PROBE_OF.pegelonline,
          probeVersion: 1,
          scope,
          reason,
          elapsedMs: 40,
        },
      ],
    });
    let state = START;
    const changes: string[][] = [];
    [
      scoped(0, 'point', 'server-error'),
      scoped(12 * HOUR, 'point', 'server-error'),
      scoped(24 * HOUR, 'point', 'server-error'),
      scoped(30 * HOUR, 'file', 'ok'),
    ].forEach((report, index) => {
      const out = advanced(state, report, `run-${index}`);
      state = out.state;
      changes.push(out.transitions.map(brief));
    });
    expect(changes).toEqual([[], [], [`opened ${pegelId(0)} unreachable`], [`superseded ${pegelId(0)} unreachable`]]);
    expect(state.series.map(one => one.scope).sort()).toEqual(['file', 'point']);
    expect(state.series.find(one => one.scope === 'point')?.incident).toBeNull();
  });

  it('reads the thresholds of run.overrides', () => {
    const report = reportOf(0, { pegelonline: 'timeout', 'open-meteo-forecast': 'timeout' });
    const run: RunFacts = {
      id: 'run-0',
      runner: 'test-runner',
      products: PRODUCTS,
      overrides: { pegelonline: { open: { checks: 1, spanMs: 0 } } },
    };
    const outcome = advance(deepFreeze(START), deepFreeze(report), run, Date.parse(report.startedAt));
    if (outcome.kind !== 'advanced') throw new Error('Expected an advance.');
    expect(outcome.transitions.map(brief)).toEqual([`opened ${pegelId(0)} unreachable`]);
    expect(seriesOf(outcome.state, 'open-meteo-forecast').incident).toBeNull();
    expect(seriesOf(outcome.state, 'open-meteo-forecast').problem).not.toBeNull();
  });
});

describe('advance: a new probe version', () => {
  const v2 = (reason: ProbeReason): Checks => ({ ...CALM, pegelonline: { reason, probeVersion: 2 } });

  it('supersedes an open incident, and a new incident in the new series names it', () => {
    const { state, changes } = replay([
      ...OUTAGE,
      { t: 30 * HOUR, checks: v2('server-error') },
      { t: 42 * HOUR, checks: v2('server-error') },
      { t: 54 * HOUR, checks: v2('server-error') },
    ]);
    expect(changes[3]).toEqual([`superseded ${pegelId(0)} unreachable`]);
    expect(changes[5]).toEqual([`opened ${pegelId(30 * HOUR)} unreachable after ${pegelId(0)}`]);
    const old = seriesOf(state, 'pegelonline', 1);
    expect(old.incident).toBeNull();
    expect(old.problem).toBeNull();
    expect(old.lastEnded).toEqual({ id: pegelId(0), at: at(30 * HOUR) });
    expect(seriesOf(state, 'pegelonline', 2).startedAt).toBe(at(30 * HOUR));
  });

  it('drops a pending problem with no transition', () => {
    const { state, changes } = replay([
      { t: 0, checks: pegel('server-error') },
      { t: 12 * HOUR, checks: v2('ok') },
    ]);
    expect(all(changes)).toEqual([]);
    expect(seriesOf(state, 'pegelonline', 1).problem).toBeNull();
  });

  it('goes back to the old series, which starts its problem from zero', () => {
    const { state } = replay([
      { t: 0, checks: pegel('server-error') },
      { t: 12 * HOUR, checks: v2('ok') },
      { t: 24 * HOUR, checks: pegel('server-error') },
    ]);
    expect(state.series.filter(one => one.product === 'pegelonline')).toHaveLength(2);
    const old = seriesOf(state, 'pegelonline', 1);
    expect(old.startedAt).toBe(at(0));
    expect(old.problem).toMatchObject({ since: at(24 * HOUR), count: 1 });
    expect(old.results).toHaveLength(2);
  });
});

describe('advance: a product that is checked no more', () => {
  const ninetyDays = 24 * HOUR + 90 * DAY;

  it('keeps its series and open incident at 90 days', () => {
    const { state, changes } = replay([...OUTAGE, { t: ninetyDays, checks: CALM }]);
    expect(changes[3]).toEqual([]);
    expect(seriesOf(state, 'pegelonline').incident?.id).toBe(pegelId(0));
  });

  it('ends its incident as expired 1 ms past 90 days, and a return gets a new series', () => {
    const { state, changes } = replay([...OUTAGE, { t: ninetyDays + 1, checks: pegel('ok') }]);
    expect(changes[3]).toEqual([`expired ${pegelId(0)} unreachable`]);
    const series = seriesOf(state, 'pegelonline');
    expect(series.startedAt).toBe(at(ninetyDays + 1));
    expect(series.results).toHaveLength(1);
    expect(series.lastEnded).toBeNull();
  });
});

function run(id: string, t: number, diagnosis: HistoryRun['diagnosis'] = null): HistoryRun {
  return { id, runner: 'seed', revision: null, startedAt: at(t), elapsedMs: 1, diagnosis };
}

const BLANK: Omit<HistorySeries, 'product' | 'scope'> = {
  probeVersion: 1,
  startedAt: at(0),
  lastRunAt: at(0),
  lastEvidenceAt: at(0),
  lastHealthyAt: at(0),
  problem: null,
  incident: null,
  lastEnded: null,
  results: [],
};

const seeded = (fields: Partial<HistoryState>): HistoryState => ({ ...START, ...fields });

describe('advance: retention', () => {
  const OLD_ID = `eccc-swob@${at(-10 * DAY)}`;
  const OLD = { product: 'eccc-swob', id: OLD_ID, class: 'unreachable', since: at(-10 * DAY), previous: null } as const;
  const SEED = seeded({
    series: [
      {
        ...BLANK,
        product: 'eccc-swob',
        scope: 'sample',
        lastRunAt: at(HOUR),
        results: [
          { at: at(0), reason: 'ok', held: false, probe: 'eccc-swob-station', elapsedMs: 1 },
          { at: at(HOUR), reason: 'ok', held: false, probe: 'eccc-swob-station', elapsedMs: 1 },
        ],
      },
    ],
    runs: [run('first', 0), run('second', HOUR)],
    transitions: [
      { type: 'opened', at: at(0), runId: 'first', incidents: [OLD] },
      { type: 'recovered', at: at(HOUR), runId: 'second', incidents: [OLD] },
    ],
  });

  it('keeps results, runs and transitions that are exactly 90 days old', () => {
    const { state } = advanced(SEED, reportOf(90 * DAY, { 'eccc-swob': 'ok' }), 'late');
    expect(seriesOf(state, 'eccc-swob').results.map(result => result.at)).toEqual([at(0), at(HOUR), at(90 * DAY)]);
    expect(state.runs.map(one => one.id)).toEqual(['first', 'second', 'late']);
    expect(state.transitions.map(one => one.type)).toEqual(['opened', 'recovered']);
  });

  it('drops them 1 ms past 90 days', () => {
    const { state } = advanced(SEED, reportOf(90 * DAY + 1, { 'eccc-swob': 'ok' }), 'late');
    expect(seriesOf(state, 'eccc-swob').results.map(result => result.at)).toEqual([at(HOUR), at(90 * DAY + 1)]);
    expect(state.runs.map(one => one.id)).toEqual(['second', 'late']);
    expect(state.transitions.map(one => one.type)).toEqual(['recovered']);
  });

  const seededRuns = (count: number): HistoryRun[] =>
    Array.from({ length: count }, (_, index) => run(`seed-${index}`, index * MINUTE));

  it('keeps 1,000 runs and cuts the oldest of 1,001', () => {
    const full = advanced(seeded({ runs: seededRuns(999) }), reportOf(DAY, CALM), 'last').state;
    expect(full.runs).toHaveLength(1000);
    expect(full.runs[0].id).toBe('seed-0');
    const over = advanced(seeded({ runs: seededRuns(1000) }), reportOf(DAY, CALM), 'last').state;
    expect(over.runs).toHaveLength(1000);
    expect(over.runs[0].id).toBe('seed-1');
    expect(over.runs[999].id).toBe('last');
  });

  const seededResults = (count: number): HistorySeries => ({
    ...BLANK,
    product: 'pegelonline',
    scope: 'point',
    results: Array.from({ length: count }, (_, index) => ({
      at: at(index * MINUTE),
      reason: 'ok' as const,
      held: false,
      probe: 'pegelonline-gauge' as const,
      elapsedMs: index,
    })),
  });

  it('keeps 1,000 results in a series and cuts the oldest of 1,001', () => {
    const full = advanced(seeded({ series: [seededResults(999)] }), reportOf(DAY, pegel('ok')), 'last').state;
    expect(seriesOf(full, 'pegelonline').results).toHaveLength(1000);
    expect(seriesOf(full, 'pegelonline').results[0].elapsedMs).toBe(0);
    const over = advanced(seeded({ series: [seededResults(1000)] }), reportOf(DAY, pegel('ok')), 'last').state;
    expect(seriesOf(over, 'pegelonline').results).toHaveLength(1000);
    expect(seriesOf(over, 'pegelonline').results[0].elapsedMs).toBe(1);
  });

  const seededTransitions = (count: number): HistoryTransition[] =>
    Array.from({ length: count }, (_, index) => ({
      type: 'recovered' as const,
      at: at(index * MINUTE),
      runId: `seed-${index}`,
      incidents: [OLD],
    }));

  it('keeps 500 transitions and cuts the oldest of 501', () => {
    const WIDE: Checks = { pegelonline: 'server-error', 'open-meteo-forecast': 'ok', 'eccc-swob': 'timeout' };
    const full = advanced(seeded({ transitions: seededTransitions(499) }), reportOf(DAY, WIDE), 'last');
    expect(full.transitions).toHaveLength(1);
    expect(full.state.transitions).toHaveLength(500);
    expect(full.state.transitions[0].runId).toBe('seed-0');
    const over = advanced(seeded({ transitions: seededTransitions(500) }), reportOf(DAY, WIDE), 'last').state;
    expect(over.transitions).toHaveLength(500);
    expect(over.transitions[0].runId).toBe('seed-1');
    expect(over.transitions[499].type).toBe('widespread-started');
  });

  it('keeps the start, count and ID of an incident open for 120 days after its first results are gone', () => {
    const { state, changes } = replay(every(0, 120 * DAY, 6 * HOUR, pegel('server-error'), 'long'));
    expect(all(changes)).toEqual([`opened ${pegelId(0)} unreachable`]);
    const series = seriesOf(state, 'pegelonline');
    expect(series.problem).toMatchObject({ since: at(0), count: 481 });
    expect(series.incident?.id).toBe(pegelId(0));
    expect(series.startedAt).toBe(at(0));
    expect(series.results[0].at).toBe(at(30 * DAY));
    expect(series.results).toHaveLength(361);
  });
});

describe('advance: one run counts once', () => {
  const before = replay([{ t: 0, checks: pegel('server-error'), id: 'first' }]).state;

  it('ignores a known run ID, even with an older start', () => {
    expect(runAdvance(before, reportOf(HOUR, pegel('ok')), 'first', BASE_MS + HOUR)).toEqual({
      kind: 'already-recorded',
    });
    expect(runAdvance(before, reportOf(-HOUR, pegel('ok')), 'first', BASE_MS)).toEqual({ kind: 'already-recorded' });
  });

  it('refuses a bad runner name also when the run ID is known', () => {
    const report = deepFreeze(reportOf(HOUR, pegel('ok')));
    expect(advance(deepFreeze(before), report, { id: 'first', runner: '', products: PRODUCTS }, BASE_MS + HOUR)).toEqual({
      kind: 'refused',
      reason: 'bad-run-name',
    });
  });

  it('refuses a report that started before the newest run', () => {
    expect(runAdvance(before, reportOf(-1, pegel('ok')), 'other', BASE_MS)).toEqual({
      kind: 'refused',
      reason: 'older',
    });
  });

  it('refuses a report with the start of the newest run under another ID', () => {
    expect(runAdvance(before, reportOf(0, pegel('ok')), 'other', BASE_MS)).toEqual({
      kind: 'refused',
      reason: 'same-start',
    });
  });

  it('takes a report 5 minutes in the future, and refuses one 1 ms more', () => {
    const now = BASE_MS + HOUR;
    const onEdge = runAdvance(before, reportOf(HOUR + 300000, pegel('ok')), 'edge', now);
    expect(onEdge.kind).toBe('advanced');
    expect(runAdvance(before, reportOf(HOUR + 300001, pegel('ok')), 'edge', now)).toEqual({
      kind: 'refused',
      reason: 'future',
    });
  });

  it('refuses a product with no facts, and a bad run ID or runner', () => {
    const attempt = (
      id: string,
      runner: string,
      products: ReadonlyMap<SourceProductId, ProductFacts>
    ): AdvanceOutcome =>
      advance(deepFreeze(before), deepFreeze(reportOf(HOUR, pegel('ok'))), { id, runner, products }, BASE_MS + HOUR);
    const noPegel = new Map([...PRODUCTS].filter(([product]) => product !== 'pegelonline'));
    expect(attempt('ok', 'home', noPegel)).toEqual({ kind: 'refused', reason: 'unknown-product' });
    expect(attempt('https://example.com/x', 'home', PRODUCTS)).toEqual({ kind: 'refused', reason: 'bad-run-name' });
    expect(attempt('ok', '', PRODUCTS)).toEqual({ kind: 'refused', reason: 'bad-run-name' });
  });

  it('gives the same incident ID to two stores that start at different runs', () => {
    const outage: Step[] = [
      { t: 0, checks: pegel('server-error'), id: 'a' },
      { t: 12 * HOUR, checks: pegel('server-error'), id: 'b' },
      { t: 24 * HOUR, checks: pegel('server-error'), id: 'c' },
    ];
    const early = replay([{ t: -2 * DAY, checks: pegel('ok'), id: 'early' }, ...outage]);
    const late = replay(outage);
    expect(seriesOf(early.state, 'pegelonline').incident?.id).toBe(pegelId(0));
    expect(seriesOf(late.state, 'pegelonline').incident?.id).toBe(pegelId(0));
  });
});

describe('advance: the order of the changes in one run', () => {
  it('lists expired, then widespread, then by product, then opened, and sorts its output', () => {
    const t = 90 * DAY + 1;
    const tciId = `tci-emergency-alerts-cap@${at(0)}`;
    const SEED = seeded({
      widespread: { since: at(t - HOUR), products: ['open-meteo-forecast'] },
      series: [
        // Out of order on purpose.
        {
          ...BLANK,
          product: 'pegelonline',
          scope: 'point',
          lastRunAt: at(t - HOUR),
          lastEvidenceAt: at(t - HOUR),
          problem: { since: at(t - 2 * DAY), count: 4, class: 'refused', classSince: at(t - 2 * DAY), classCount: 4 },
          incident: {
            id: pegelId(t - 2 * DAY),
            openedAt: at(t - DAY),
            class: 'refused',
            healthyChecks: 1,
            previous: null,
          },
        },
        {
          ...BLANK,
          product: 'tci-emergency-alerts-cap',
          scope: 'index-only',
          problem: { since: at(0), count: 2, class: 'contract', classSince: at(0), classCount: 2 },
          incident: { id: tciId, openedAt: at(0), class: 'contract', healthyChecks: 0, previous: null },
        },
        {
          ...BLANK,
          product: 'eccc-swob',
          scope: 'sample',
          lastRunAt: at(t - HOUR),
          lastEvidenceAt: at(t - HOUR),
          problem: { since: at(t - DAY), count: 2, class: 'partial', classSince: at(t - DAY), classCount: 2 },
        },
      ],
      runs: [run('seed', t - HOUR, 'widespread')],
    });
    const out = advanced(
      SEED,
      reportOf(t, { pegelonline: 'ok', 'open-meteo-forecast': 'ok', 'eccc-swob': 'partial-answer', 'nea-rain': 'ok' }),
      'mixed'
    );
    expect(out.transitions.map(brief)).toEqual([
      `expired ${tciId} contract`,
      'widespread-ended open-meteo-forecast',
      `recovered ${pegelId(t - 2 * DAY)} refused`,
      `opened eccc-swob@${at(t - DAY)} partial`,
    ]);
    expect(out.state.series.map(one => one.product)).toEqual([
      'eccc-swob',
      'nea-rain',
      'open-meteo-forecast',
      'pegelonline',
    ]);
    expect(out.state.transitions).toEqual(out.transitions);
  });
});
